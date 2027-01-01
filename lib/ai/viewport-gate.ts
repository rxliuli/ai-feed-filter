export const DEFAULT_AI_VIEWPORT_ROOT_MARGIN = '400px 0px 1200px 0px'
export const DEFAULT_AI_VIEWPORT_DWELL_MS = 150

export interface ViewportAiGateOptions {
  /** Called once a tracked element has dwelled inside the lookahead zone while the page is visible. */
  onEligible: (id: string, text: string, element: Element, inViewport: boolean) => void
  /** Optional IntersectionObserver root (defaults to `null`, i.e. top-level viewport). */
  root?: Element | Document | null
  /** IntersectionObserver rootMargin for pre-classifying posts just outside the viewport. */
  rootMargin?: string
  /** Milliseconds an element must stay inside the lookahead zone before enqueueing (skips fast flick-scroll). */
  dwellMs?: number
  /** Optional shorter dwell (ms) when the element is already visible inside the active viewport. */
  inViewportDwellMs?: number
  /** Optional visibility reader override (defaults to `document.visibilityState`). */
  getVisibilityState?: () => DocumentVisibilityState
}

export interface ViewportAiGate {
  /** Start tracking an element for viewport-gated AI classification (safe to call on recycled DOM nodes). */
  track(element: Element, id: string, text: string): void
  /** Stop tracking an element and cancel any pending dwell timer. */
  untrack(element: Element): void
  /** Clear all tracked elements and pending dwell timers (e.g. when AI topics change or pause). */
  clear(): void
  /** Permanently disconnect observer and remove event listeners. */
  destroy(): void
}

interface TrackedEntry {
  id: string
  text: string
  timer: ReturnType<typeof setTimeout> | null
  inViewport: boolean
}

/**
 * Viewport + lookahead gate for AI classification.
 *
 * Prevents classifying offscreen items (e.g. prefetched GraphQL pages on X or 30+ DOM rows on HN/Reddit)
 * until they enter the viewport or lookahead `rootMargin`, dwell briefly (skipping fast scroll-by),
 * and the tab is actually visible (`document.visibilityState === 'visible'`).
 */
export function createViewportAiGate(options: ViewportAiGateOptions): ViewportAiGate {
  const {
    onEligible,
    root = null,
    rootMargin = DEFAULT_AI_VIEWPORT_ROOT_MARGIN,
    dwellMs = DEFAULT_AI_VIEWPORT_DWELL_MS,
    inViewportDwellMs = dwellMs,
    getVisibilityState = () => (typeof document !== 'undefined' ? document.visibilityState : 'visible'),
  } = options

  const tracked = new Map<Element, TrackedEntry>()
  const intersecting = new Set<Element>()
  let destroyed = false

  function isVisible(): boolean {
    return getVisibilityState() === 'visible'
  }

  function isRectInViewport(rect: DOMRectReadOnly | undefined): boolean {
    if (!rect || typeof window === 'undefined') return false
    return rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight
  }

  function clearTimer(entry: TrackedEntry) {
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
  }

  function untrackInternal(el: Element) {
    const entry = tracked.get(el)
    if (entry) {
      clearTimer(entry)
      tracked.delete(el)
    }
    intersecting.delete(el)
    observer?.unobserve(el)
  }

  function fireEligible(el: Element) {
    if (destroyed) return
    const entry = tracked.get(el)
    if (!entry) return
    entry.timer = null
    if (!el.isConnected || !intersecting.has(el) || !isVisible()) return
    const { id, text, inViewport } = entry
    untrackInternal(el)
    onEligible(id, text, el, inViewport)
  }

  function scheduleDwell(el: Element) {
    if (destroyed || !isVisible()) return
    const entry = tracked.get(el)
    if (!entry || entry.timer !== null || !intersecting.has(el)) return
    const effectiveDwell = entry.inViewport ? inViewportDwellMs : dwellMs
    if (effectiveDwell <= 0) {
      fireEligible(el)
      return
    }
    entry.timer = setTimeout(() => fireEligible(el), effectiveDwell)
  }

  const observer: IntersectionObserver | null =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(
          (entries) => {
            if (destroyed) return
            for (const ioEntry of entries) {
              const el = ioEntry.target
              const entry = tracked.get(el)
              if (!entry) {
                observer?.unobserve(el)
                intersecting.delete(el)
                continue
              }
              if (ioEntry.isIntersecting) {
                entry.inViewport = isRectInViewport(ioEntry.boundingClientRect)
                intersecting.add(el)
                scheduleDwell(el)
              } else {
                entry.inViewport = false
                intersecting.delete(el)
                clearTimer(entry)
              }
            }
          },
          { root, rootMargin, threshold: 0 },
        )
      : null

  function handleVisibilityChange() {
    if (destroyed) return
    if (isVisible()) {
      for (const el of Array.from(intersecting)) {
        if (!el.isConnected) {
          untrackInternal(el)
          continue
        }
        scheduleDwell(el)
      }
    } else {
      for (const entry of tracked.values()) {
        clearTimer(entry)
      }
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  return {
    track(element: Element, id: string, text: string) {
      if (destroyed || !element.isConnected) return
      if (!observer) {
        if (isVisible()) onEligible(id, text, element, true)
        return
      }

      const existing = tracked.get(element)
      if (existing) {
        if (existing.id === id && existing.text === text) {
          if (intersecting.has(element)) scheduleDwell(element)
          return
        }
        // Recycled DOM node with a new item ID: reset dwell timer for the new item
        clearTimer(existing)
        existing.id = id
        existing.text = text
        if (intersecting.has(element)) {
          scheduleDwell(element)
        }
        return
      }

      tracked.set(element, { id, text, timer: null, inViewport: false })
      observer.observe(element)
    },

    untrack(element: Element) {
      untrackInternal(element)
    },

    clear() {
      for (const [el, entry] of tracked) {
        clearTimer(entry)
        observer?.unobserve(el)
      }
      tracked.clear()
      intersecting.clear()
    },

    destroy() {
      if (destroyed) return
      destroyed = true
      for (const entry of tracked.values()) {
        clearTimer(entry)
      }
      tracked.clear()
      intersecting.clear()
      observer?.disconnect()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      }
    },
  }
}
