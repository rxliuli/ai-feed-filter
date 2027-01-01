import type { AiTweetInput } from './types'

export const DEFAULT_AI_BATCH_SIZE = 20
export const DEFAULT_AI_LOOKAHEAD_MIN_BATCH = 6
export const DEFAULT_AI_FLUSH_DELAY_MS = 350
export const DEFAULT_AI_URGENT_FLUSH_DELAY_MS = 220
export const DEFAULT_AI_MAX_CONCURRENT_BATCHES = 1
export const DEFAULT_AI_NEAR_VIEWPORT_ROOT_MARGIN = '100px 0px 350px 0px'

export interface AiBatchQueueOptions {
  /** Called with a coalesced batch of items ready for classification. */
  onFlush: (batch: AiTweetInput[]) => Promise<void>
  /** Guard evaluated before enqueuing or flushing (e.g. filterEnabled && hasProvider && !backoff). */
  isActive: () => boolean
  /** Optional guard to skip IDs that are already cached or dismissed. */
  shouldSkip?: (id: string) => boolean
  /** Maximum items per single batch request (default 20). */
  maxBatchSize?: number
  /**
   * Minimum buffered items before off-screen lookahead items start a flush timer (default 6).
   * Prevents 1-2 item off-screen requests during slow reading scroll while urgent/near-viewport
   * items still flush promptly via `urgentFlushDelayMs`.
   */
  lookaheadMinBatchSize?: number
  /** Coalesce delay (ms) once off-screen lookahead reaches `lookaheadMinBatchSize` (default 350). */
  flushDelayMs?: number
  /** Coalesce delay (ms) for items inside or approaching the active viewport (default 220). */
  urgentFlushDelayMs?: number
  /** Maximum concurrent in-flight classification requests (default 1). */
  maxConcurrentBatches?: number
  /** Optional IntersectionObserver root (defaults to `null`, i.e. top-level viewport). */
  root?: Element | Document | null
  /** IntersectionObserver rootMargin for promoting buffered lookahead items to urgent before they enter view. */
  nearViewportRootMargin?: string
  /** Optional visibility reader override (defaults to `document.visibilityState`). */
  getVisibilityState?: () => DocumentVisibilityState
}

export interface AiBatchQueue {
  enqueue(id: string, text: string, element?: Element | null, urgent?: boolean): void
  has(id: string): boolean
  isPending(id: string): boolean
  unobserveElement(element: Element): void
  clear(): void
  destroy(): void
}

interface QueuedEntry {
  text: string
  element: Element | null
  urgent: boolean
}

/**
 * Coalescing AI classification batch queue shared by X.com and multi-site adapters.
 *
 * Solves two production fragmentation failure modes verified in real Chrome on x.com:
 * 1. `finally` preemption + orphaned timers: never drains sub-threshold queued items
 *    early while a debounce timer is pending, and always cancels the timer on flush.
 * 2. Slow-scroll lookahead drip: holds far-offscreen (`>350px` below viewport) lookahead
 *    items until either `lookaheadMinBatchSize` accumulate OR any queued element approaches
 *    the active viewport (`nearViewportRootMargin`), keeping visible latency fast while
 *    eliminating 1-2 item off-screen requests.
 */
export function createAiBatchQueue(options: AiBatchQueueOptions): AiBatchQueue {
  const {
    onFlush,
    isActive,
    shouldSkip,
    maxBatchSize = DEFAULT_AI_BATCH_SIZE,
    lookaheadMinBatchSize = DEFAULT_AI_LOOKAHEAD_MIN_BATCH,
    flushDelayMs = DEFAULT_AI_FLUSH_DELAY_MS,
    urgentFlushDelayMs = DEFAULT_AI_URGENT_FLUSH_DELAY_MS,
    maxConcurrentBatches = DEFAULT_AI_MAX_CONCURRENT_BATCHES,
    root = null,
    nearViewportRootMargin = DEFAULT_AI_NEAR_VIEWPORT_ROOT_MARGIN,
    getVisibilityState = () => (typeof document !== 'undefined' ? document.visibilityState : 'visible'),
  } = options

  const queue = new Map<string, QueuedEntry>()
  const pendingIds = new Set<string>()
  const queuedIdByElement = new Map<Element, string>()

  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let flushTimerUrgent = false
  let inFlight = 0
  let deferredFlush = false
  let hasUrgent = false
  let destroyed = false

  function isVisible(): boolean {
    return getVisibilityState() === 'visible'
  }

  function cancelTimer(): void {
    if (flushTimer !== null) {
      clearTimeout(flushTimer)
      flushTimer = null
      flushTimerUrgent = false
    }
  }

  function unobserveEl(el: Element | null): void {
    if (!el) return
    queuedIdByElement.delete(el)
    nearObserver?.unobserve(el)
  }

  function recomputeHasUrgent(): void {
    hasUrgent = false
    for (const entry of queue.values()) {
      if (entry.urgent) {
        hasUrgent = true
        return
      }
    }
  }

  function scheduleIfReady(): void {
    if (destroyed || !isActive()) {
      cancelTimer()
      return
    }
    if (queue.size === 0) {
      cancelTimer()
      return
    }
    if (queue.size >= maxBatchSize) {
      cancelTimer()
      void flush()
      return
    }
    if (hasUrgent) {
      if (flushTimer === null || !flushTimerUrgent) {
        cancelTimer()
        flushTimerUrgent = true
        flushTimer = setTimeout(() => {
          flushTimer = null
          flushTimerUrgent = false
          void flush()
        }, urgentFlushDelayMs)
      }
      return
    }
    if (queue.size >= lookaheadMinBatchSize) {
      if (flushTimer === null) {
        flushTimerUrgent = false
        flushTimer = setTimeout(() => {
          flushTimer = null
          flushTimerUrgent = false
          void flush()
        }, flushDelayMs)
      }
    }
  }

  const nearObserver: IntersectionObserver | null =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(
          (entries) => {
            if (destroyed) return
            let promoted = false
            for (const ioEntry of entries) {
              const el = ioEntry.target
              const id = queuedIdByElement.get(el)
              if (!id || !el.isConnected) {
                unobserveEl(el)
                continue
              }
              if (ioEntry.isIntersecting && isVisible()) {
                const entry = queue.get(id)
                if (entry && !entry.urgent) {
                  entry.urgent = true
                  hasUrgent = true
                  promoted = true
                }
                unobserveEl(el)
              }
            }
            if (promoted) {
              scheduleIfReady()
            }
          },
          { root, rootMargin: nearViewportRootMargin, threshold: 0 },
        )
      : null

  async function flush(): Promise<void> {
    if (destroyed) return
    if (!isActive()) {
      clear()
      return
    }
    if (queue.size === 0) {
      cancelTimer()
      return
    }
    if (inFlight >= maxConcurrentBatches) {
      deferredFlush = true
      return
    }

    cancelTimer()
    deferredFlush = false

    const batch: AiTweetInput[] = []
    for (const [id, entry] of queue) {
      batch.push({ id, text: entry.text })
      unobserveEl(entry.element)
      queue.delete(id)
      pendingIds.add(id)
      if (batch.length >= maxBatchSize) break
    }
    recomputeHasUrgent()

    if (batch.length === 0) return

    inFlight++
    try {
      await onFlush(batch)
    } finally {
      for (const item of batch) {
        pendingIds.delete(item.id)
      }
      inFlight--
      if (!destroyed && queue.size > 0 && isActive()) {
        if (queue.size >= maxBatchSize) {
          deferredFlush = false
          void flush()
        } else if (deferredFlush && (hasUrgent || queue.size >= lookaheadMinBatchSize)) {
          deferredFlush = false
          void flush()
        } else {
          deferredFlush = false
          scheduleIfReady()
        }
      } else {
        deferredFlush = false
      }
    }
  }

  function clear(): void {
    cancelTimer()
    deferredFlush = false
    hasUrgent = false
    for (const el of Array.from(queuedIdByElement.keys())) {
      nearObserver?.unobserve(el)
    }
    queuedIdByElement.clear()
    queue.clear()
  }

  return {
    enqueue(id: string, text: string, element: Element | null = null, urgent = false) {
      if (destroyed || !isActive()) return
      if (pendingIds.has(id) || queue.has(id) || shouldSkip?.(id)) return

      // If IntersectionObserver is unavailable or no element was provided, treat as urgent so items never stall
      const effectiveUrgent = urgent || !element || !nearObserver
      queue.set(id, { text, element, urgent: effectiveUrgent })
      if (effectiveUrgent) {
        hasUrgent = true
      } else if (element && nearObserver) {
        queuedIdByElement.set(element, id)
        nearObserver.observe(element)
      }

      scheduleIfReady()
    },

    has(id: string): boolean {
      return queue.has(id)
    },

    isPending(id: string): boolean {
      return pendingIds.has(id)
    },

    unobserveElement(element: Element): void {
      unobserveEl(element)
    },

    clear,

    destroy(): void {
      if (destroyed) return
      destroyed = true
      clear()
      nearObserver?.disconnect()
    },
  }
}
