import {
  messager,
  type ChangeType,
  type IncrementSiteStatsInput,
  type InitData,
  type ReportAiFeedbackInput,
  type RulePreviewInput,
  type SaveRecentSamplesInput,
} from '@/lib/message'
import { feedItemToSample, type AskAiSample } from '@/lib/ask-ai/samples'
import { BRIDGE_PING_EVENT, BRIDGE_READY_EVENT, eventMessager } from '@/lib/event-message'
import {
  compileRules,
  evaluateFeedItemCondition,
  matchCompiledRulesForItem,
  type CompiledRule,
} from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'
import { evaluateAiScores, shouldSendTextToAi } from '@/lib/ai/evaluate'
import {
  createAiBatchQueue,
  DEFAULT_AI_FLUSH_DELAY_MS,
  DEFAULT_AI_LOOKAHEAD_MIN_BATCH,
  DEFAULT_AI_URGENT_FLUSH_DELAY_MS,
} from '@/lib/ai/batch-queue'
import { createViewportAiGate } from '@/lib/ai/viewport-gate'
import type { AiClassificationBatchResult, AiContentConfig, ClassifyAiBatchInput } from '@/lib/ai/types'
import { ensurePageThemeSync, ensureSiteFilterStyles } from './banner'
import { getFeedItemAiText, getFeedItemCoreText, type FeedItem, type PlatformId, type SiteAdapter } from './types'

const STATS_FLUSH_DELAY_MS = 1000

export interface SiteFilterRuntimeOptions {
  /** Override urgent flush delay for in-viewport items in ms (default 220) */
  urgentFlushDelayMs?: number
  /** Override batch flush delay for offscreen lookahead items in ms (default 350) */
  flushDelayMs?: number
  /** Override minimum buffered items before offscreen lookahead starts a flush timer (default 6) */
  lookaheadMinBatchSize?: number
  /** Override in-viewport dwell time in ms (default 80) */
  inViewportDwellMs?: number
  /** Override offscreen lookahead dwell time in ms (default 150) */
  dwellMs?: number
}

export interface SiteTransport {
  waitReady?(): Promise<void>
  getInitData(platform: PlatformId): Promise<InitData>
  getMergedRules(platform: PlatformId): Promise<FilterRule[]>
  getFilterEnabled(platform: PlatformId): Promise<boolean>
  getAiConfig(): Promise<AiContentConfig>
  classifyTweetsAi(input: ClassifyAiBatchInput): Promise<AiClassificationBatchResult>
  reportAiFeedback(input: ReportAiFeedbackInput): Promise<void>
  saveAiMatchStats(topicCounts: Record<string, number>): Promise<void>
  incrementSiteStats(input: IncrementSiteStatsInput): Promise<void>
  saveRecentSamples?(input: SaveRecentSamplesInput): Promise<void>
  getActiveRulePreview?(): Promise<RulePreviewInput | null>
  onGetLivePageSamples?(handler: () => AskAiSample[]): (() => void) | void
  onSetRulePreview?(
    handler: (input: RulePreviewInput | null) => { matchedCount: number; total: number },
  ): (() => void) | void
  onDataChanged(handler: (type: ChangeType) => void): (() => void) | void
}

/** Direct extension messaging transport for ISOLATED-world content scripts (HN, Reddit) */
export function createIsolatedTransport(): SiteTransport {
  return {
    getInitData: (platform) => messager.sendMessage('getInitData', platform),
    getMergedRules: (platform) => messager.sendMessage('getMergedRules', platform),
    getFilterEnabled: (platform) => messager.sendMessage('getFilterEnabled', platform),
    getAiConfig: () => messager.sendMessage('getAiConfig', undefined),
    classifyTweetsAi: (input) => messager.sendMessage('classifyTweetsAi', input),
    reportAiFeedback: (input) => messager.sendMessage('reportAiFeedback', input),
    saveAiMatchStats: (counts) => messager.sendMessage('saveAiMatchStats', counts),
    incrementSiteStats: (input) => messager.sendMessage('incrementSiteStats', input),
    saveRecentSamples: (input) => messager.sendMessage('saveRecentSamples', input),
    getActiveRulePreview: () => messager.sendMessage('getActiveRulePreview', undefined),
    onGetLivePageSamples: (handler) => messager.onMessage('getLivePageSamples', () => handler()),
    onSetRulePreview: (handler) => messager.onMessage('setRulePreview', ({ data }) => handler(data)),
    onDataChanged: (handler) => messager.onMessage('dataChanged', ({ data }) => handler(data)),
  }
}

/** CustomEvent bridge transport for MAIN-world Vista content scripts (YouTube, Bluesky) */
export function createEventBridgeTransport(): SiteTransport {
  return {
    waitReady: () =>
      new Promise<void>((resolve) => {
        let settled = false
        let pingTimer: ReturnType<typeof setInterval> | null = null
        let timeoutTimer: ReturnType<typeof setTimeout> | null = null
        const done = () => {
          if (settled) return
          settled = true
          window.removeEventListener(BRIDGE_READY_EVENT, done)
          if (pingTimer) clearInterval(pingTimer)
          if (timeoutTimer) clearTimeout(timeoutTimer)
          resolve()
        }
        window.addEventListener(BRIDGE_READY_EVENT, done, { once: true })
        window.dispatchEvent(new CustomEvent(BRIDGE_PING_EVENT))
        pingTimer = setInterval(() => {
          window.dispatchEvent(new CustomEvent(BRIDGE_PING_EVENT))
        }, 50)
        // Safety fallback so we never hang if bridge announced earlier or fails
        timeoutTimer = setTimeout(done, 1500)
      }),
    getInitData: (platform) => eventMessager.sendMessage('getInitData', platform),
    getMergedRules: (platform) => eventMessager.sendMessage('getMergedRules', platform),
    getFilterEnabled: (platform) => eventMessager.sendMessage('getFilterEnabled', platform),
    getAiConfig: () => eventMessager.sendMessage('getAiConfig', undefined),
    classifyTweetsAi: (input) => eventMessager.sendMessage('classifyTweetsAi', input),
    reportAiFeedback: (input) => eventMessager.sendMessage('reportAiFeedback', input),
    saveAiMatchStats: (counts) => eventMessager.sendMessage('saveAiMatchStats', counts),
    incrementSiteStats: (input) => eventMessager.sendMessage('incrementSiteStats', input),
    saveRecentSamples: (input) => eventMessager.sendMessage('saveRecentSamples', input),
    getActiveRulePreview: () => eventMessager.sendMessage('getActiveRulePreview', undefined),
    onGetLivePageSamples: (handler) => eventMessager.onMessage('getLivePageSamples', () => handler()),
    onSetRulePreview: (handler) => eventMessager.onMessage('setRulePreview', ({ data }) => handler(data)),
    onDataChanged: (handler) => eventMessager.onMessage('dataChanged', ({ data }) => handler(data)),
  }
}

function waitForBody(): Promise<void> {
  if (document.body) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      if (document.body) {
        document.removeEventListener('DOMContentLoaded', done)
        observer.disconnect()
        resolve()
      }
    }
    const observer = new MutationObserver(done)
    observer.observe(document.documentElement, { childList: true })
    document.addEventListener('DOMContentLoaded', done)
  })
}

/**
 * Shared filter runtime for site adapters (Hacker News, Reddit, YouTube, Bluesky, etc.).
 * Works in both ISOLATED world (default) and MAIN world (via `createEventBridgeTransport()`).
 */
export function runSiteFilter(
  adapter: SiteAdapter,
  transport: SiteTransport = createIsolatedTransport(),
  runtimeOptions: SiteFilterRuntimeOptions = {},
): () => void {
  const urgentFlushDelayMs = runtimeOptions.urgentFlushDelayMs ?? DEFAULT_AI_URGENT_FLUSH_DELAY_MS
  const flushDelayMs = runtimeOptions.flushDelayMs ?? DEFAULT_AI_FLUSH_DELAY_MS
  const lookaheadMinBatchSize = runtimeOptions.lookaheadMinBatchSize ?? DEFAULT_AI_LOOKAHEAD_MIN_BATCH
  const inViewportDwellMs = runtimeOptions.inViewportDwellMs ?? 80
  const dwellMs = runtimeOptions.dwellMs

  let destroyed = false
  let rules: FilterRule[] = []
  let compiled: CompiledRule[] = []
  let enabled = true
  let aiConfig: AiContentConfig = {
    defaultDisplayMode: 'collapsed',
    hasProvider: false,
    providerKind: 'shared-server',
    topicsSignature: '[]',
    topics: [],
  }
  let aiPausedReason: 'quota' | 'auth' | null = null
  let aiBackoffUntil = 0

  const itemsById = new Map<string, FeedItem>()
  const scannedIds = new Set<string>()
  const ruleMatchedIds = new Set<string>()
  const expandedIds = new Set<string>()

  // AI state
  const aiScoreCache = new Map<string, Record<string, number>>()
  const aiDismissedIds = new Set<string>()
  const aiExpandedIds = new Set<string>()
  const aiMatchedIds = new Set<string>()

  // Batched stats deltas
  let pendingStatsDelta = { scanned: 0, marked: 0, hidden: 0 }
  const pendingRuleDeltas: Record<string, number> = {}
  const pendingAiTopicDeltas: Record<string, number> = {}
  const pendingSamples = new Map<string, AskAiSample>()
  let statsTimer: ReturnType<typeof setTimeout> | null = null

  function flushStatsNow() {
    if (statsTimer) {
      clearTimeout(statsTimer)
      statsTimer = null
    }
    const delta = pendingStatsDelta
    pendingStatsDelta = { scanned: 0, marked: 0, hidden: 0 }

    const ruleDeltas: Record<string, number> = {}
    for (const [k, v] of Object.entries(pendingRuleDeltas)) {
      if (v > 0) ruleDeltas[k] = v
      delete pendingRuleDeltas[k]
    }

    const aiDeltas: Record<string, number> = {}
    for (const [k, v] of Object.entries(pendingAiTopicDeltas)) {
      if (v > 0) aiDeltas[k] = v
      delete pendingAiTopicDeltas[k]
    }

    if (delta.scanned > 0 || delta.marked > 0 || delta.hidden > 0 || Object.keys(ruleDeltas).length > 0) {
      transport
        .incrementSiteStats({
          platform: adapter.id,
          delta,
          ruleDeltas,
        })
        .catch(() => {})
    }

    if (Object.keys(aiDeltas).length > 0) {
      transport.saveAiMatchStats(aiDeltas).catch(() => {})
    }

    if (pendingSamples.size > 0 && transport.saveRecentSamples) {
      const samples = Array.from(pendingSamples.values()).slice(0, 50)
      pendingSamples.clear()
      transport.saveRecentSamples({ platform: adapter.id, samples }).catch(() => {})
    }
  }

  function scheduleStatsFlush() {
    if (statsTimer || destroyed) return
    statsTimer = setTimeout(() => {
      statsTimer = null
      flushStatsNow()
    }, STATS_FLUSH_DELAY_MS)
  }

  function isAiActive(): boolean {
    return enabled && aiConfig.hasProvider && aiPausedReason === null && aiConfig.topics.some((t) => t.enabled)
  }

  function itemKey(itemId: string): string {
    return `${adapter.id}:${itemId}`
  }

  function rawIdFromKey(key: string): string {
    return key.slice(adapter.id.length + 1)
  }

  const aiBatchQueue = createAiBatchQueue({
    isActive: () => !destroyed && isAiActive() && Date.now() >= aiBackoffUntil,
    shouldSkip: (key) => aiScoreCache.has(key) || aiDismissedIds.has(rawIdFromKey(key)),
    flushDelayMs,
    urgentFlushDelayMs,
    lookaheadMinBatchSize,
    onFlush: async (batch) => {
      const signatureAtRequest = aiConfig.topicsSignature
      try {
        const res = await transport.classifyTweetsAi({ items: batch, platform: adapter.id })
        if (destroyed) return
        if (res.authRequired) {
          aiPausedReason = 'auth'
          aiBatchQueue.clear()
          viewportAiGate.clear()
          return
        }
        if (res.quotaExhausted) {
          aiPausedReason = 'quota'
          aiBatchQueue.clear()
          viewportAiGate.clear()
        }
        if (res.retryAfterMs && res.retryAfterMs > 0) {
          aiBackoffUntil = Math.max(aiBackoffUntil, Date.now() + res.retryAfterMs)
          aiBatchQueue.clear()
        }
        if (signatureAtRequest !== aiConfig.topicsSignature) return

        if (res.results) {
          const updatedItems: FeedItem[] = []
          for (const [key, scores] of Object.entries(res.results)) {
            aiScoreCache.set(key, scores)
            const rawId = rawIdFromKey(key)
            const item = itemsById.get(rawId)
            if (item && item.element.isConnected) {
              viewportAiGate.untrack(item.element)
              updatedItems.push(item)
            }
          }
          if (updatedItems.length > 0) {
            processItems(updatedItems)
          }
        }
      } catch {
        // Non-fatal: fail open and keep feed readable
      }
    },
  })

  const viewportAiGate = createViewportAiGate({
    dwellMs,
    inViewportDwellMs,
    onEligible: (key, text, el, inViewport) => {
      aiBatchQueue.enqueue(key, text, el, inViewport)
    },
  })

  function processItem(item: FeedItem): boolean {
    if (destroyed || !item.element.isConnected) return false
    itemsById.set(item.id, item)

    if (!enabled || item.skipFilter) {
      viewportAiGate.untrack(item.element)
      adapter.clearAction(item)
      return true
    }

    if (!scannedIds.has(item.id)) {
      scannedIds.add(item.id)
      pendingStatsDelta.scanned++
      if (pendingSamples.size < 50) {
        pendingSamples.set(item.id, feedItemToSample(item))
      }
      scheduleStatsFlush()
    }

    if (expandedIds.has(item.id)) {
      viewportAiGate.untrack(item.element)
      adapter.clearAction(item)
      return true
    }

    // 1. Expression / author list rules
    const matchedRule = matchCompiledRulesForItem(compiled, item)
    if (matchedRule) {
      const action: 'mark' | 'hide' = matchedRule.action === 'hide' || matchedRule.action === 'block' ? 'hide' : 'mark'
      viewportAiGate.untrack(item.element)
      adapter.applyAction(
        item,
        { kind: 'rule', ruleName: matchedRule.name, action },
        {
          onExpand: () => {
            expandedIds.add(item.id)
            viewportAiGate.untrack(item.element)
            adapter.clearAction(item)
          },
        },
      )
      if (!ruleMatchedIds.has(item.id)) {
        ruleMatchedIds.add(item.id)
        if (action === 'hide') pendingStatsDelta.hidden++
        else pendingStatsDelta.marked++
        pendingRuleDeltas[matchedRule.id] = (pendingRuleDeltas[matchedRule.id] ?? 0) + 1
        scheduleStatsFlush()
      }
      return true
    }

    // 2. AI topic filtering
    if (isAiActive() && !aiDismissedIds.has(item.id)) {
      const coreText = getFeedItemCoreText(item)
      if (shouldSendTextToAi(coreText)) {
        const aiText = getFeedItemAiText(item)
        const key = itemKey(item.id)
        const cachedScores = aiScoreCache.get(key)
        if (cachedScores) {
          const decision = evaluateAiScores(cachedScores, aiConfig.topics, aiConfig.defaultDisplayMode)
          if (decision) {
            const isExpanded = aiExpandedIds.has(item.id)
            const topicThreshold = aiConfig.topics.find((t) => t.id === decision.topicId)?.threshold ?? 0.75
            viewportAiGate.untrack(item.element)
            adapter.applyAction(
              item,
              {
                kind: 'ai',
                topicId: decision.topicId,
                topicName: decision.topicName,
                score: decision.score,
                displayMode: decision.displayMode,
              },
              {
                initialExpanded: isExpanded,
                onExpand: () => {
                  aiExpandedIds.add(item.id)
                  viewportAiGate.untrack(item.element)
                  processItem(item)
                },
                onToggleExpand: (expanded) => {
                  if (destroyed || !item.element.isConnected) return false
                  const prevExpanded = aiExpandedIds.has(item.id)
                  if (expanded) aiExpandedIds.add(item.id)
                  else aiExpandedIds.delete(item.id)
                  viewportAiGate.untrack(item.element)
                  const applied = processItem(item)
                  if (!applied) {
                    if (prevExpanded) aiExpandedIds.add(item.id)
                    else aiExpandedIds.delete(item.id)
                  }
                  return applied
                },
                onFeedback: () => {
                  const wasExpanded = aiExpandedIds.has(item.id)
                  aiExpandedIds.delete(item.id)
                  aiDismissedIds.add(item.id)
                  viewportAiGate.untrack(item.element)
                  adapter.clearAction(item)
                  transport
                    .reportAiFeedback({
                      topicId: decision.topicId,
                      tweetText: coreText,
                      aiText,
                      platform: adapter.id,
                      score: decision.score,
                      threshold: topicThreshold,
                      wasExpanded,
                    })
                    .catch(() => {})
                },
              },
            )
            if (!aiMatchedIds.has(item.id)) {
              aiMatchedIds.add(item.id)
              if (decision.displayMode === 'hidden') pendingStatsDelta.hidden++
              else pendingStatsDelta.marked++
              pendingAiTopicDeltas[decision.topicId] = (pendingAiTopicDeltas[decision.topicId] ?? 0) + 1
              scheduleStatsFlush()
            }
            return true
          }
          adapter.clearAction(item)
          return true
        }
        if (!aiBatchQueue.has(key) && !aiBatchQueue.isPending(key)) {
          viewportAiGate.track(item.element, key, aiText)
        }
        return false
      }
    }

    viewportAiGate.untrack(item.element)
    adapter.clearAction(item)
    return true
  }

  function processItems(items: FeedItem[]) {
    if (destroyed || items.length === 0) return
    adapter.prepareActions?.(items)
    for (const item of items) {
      processItem(item)
    }
  }

  function reprocessAll() {
    const live: FeedItem[] = []
    for (const [id, item] of itemsById) {
      if (!item.element.isConnected) {
        viewportAiGate.untrack(item.element)
        itemsById.delete(id)
        continue
      }
      live.push(item)
    }
    if (live.length > 0) {
      processItems(live)
    }
  }

  let stopObserve: (() => void) | null = null
  let initialized = false
  const stopTransportListeners: Array<() => void> = []

  function registerTransportListener(unsub: (() => void) | void) {
    if (typeof unsub === 'function') {
      stopTransportListeners.push(unsub)
    }
  }

  async function init() {
    ensureSiteFilterStyles()

    const initDataPromise = Promise.resolve(transport.waitReady?.()).then(() => transport.getInitData(adapter.id))

    let data: InitData
    try {
      ;[, data] = await Promise.all([waitForBody(), initDataPromise])
    } catch {
      return
    }
    if (destroyed) return

    ensurePageThemeSync()
    rules = data.rules
    compiled = compileRules(rules)
    enabled = data.enabled
    aiConfig = data.aiConfig
    aiPausedReason = null
    aiBackoffUntil = 0
    initialized = true

    stopObserve = adapter.observe((items) => {
      processItems(items)
      if (currentPreview) {
        for (const item of items) {
          applyPreviewToItem(item)
        }
      }
    })

    // Restore active rule preview after navigation/pagination
    transport
      .getActiveRulePreview?.()
      .then((preview) => {
        if (!destroyed && preview && preview.platform === adapter.id) {
          applyRulePreview(preview)
        }
      })
      .catch(() => {})
  }

  registerTransportListener(
    transport.onGetLivePageSamples?.(() => {
      if (destroyed) return []
      const live: AskAiSample[] = []
      for (const [id, item] of itemsById) {
        if (!item.element.isConnected) {
          itemsById.delete(id)
          continue
        }
        live.push(feedItemToSample(item))
        if (live.length >= 120) break
      }
      return live
    }),
  )

  const PREVIEW_ATTR = 'data-tf-rule-preview'
  let currentPreview: RulePreviewInput | null = null
  let currentPreviewIdSet: Set<string> | null = null

  function clearPreviewHighlights() {
    for (const el of document.querySelectorAll(`[${PREVIEW_ATTR}]`)) {
      el.removeAttribute(PREVIEW_ATTR)
      const h = el as HTMLElement
      h.style.removeProperty('outline')
      h.style.removeProperty('outline-offset')
      h.style.removeProperty('background-color')
    }
  }

  function applyPreviewToItem(item: FeedItem): boolean {
    if (!currentPreview || currentPreview.platform !== adapter.id) return false
    const matched = currentPreviewIdSet
      ? currentPreviewIdSet.has(item.id)
      : Boolean(currentPreview.condition?.trim() && evaluateFeedItemCondition(currentPreview.condition, item))
    if (matched) {
      const h = item.element as HTMLElement
      h.setAttribute(PREVIEW_ATTR, '1')
      h.style.setProperty('outline', '2px dashed #f59e0b', 'important')
      h.style.setProperty('outline-offset', '2px', 'important')
      h.style.setProperty('background-color', 'rgba(245, 158, 11, 0.14)', 'important')
    }
    return matched
  }

  function applyRulePreview(preview: RulePreviewInput | null): { matchedCount: number; total: number } {
    clearPreviewHighlights()
    currentPreview = preview && preview.platform === adapter.id ? preview : null
    currentPreviewIdSet = currentPreview?.matchedIds ? new Set(currentPreview.matchedIds) : null
    if (!currentPreview) {
      return { matchedCount: 0, total: itemsById.size }
    }
    let matchedCount = 0
    let total = 0
    for (const [id, item] of itemsById) {
      if (!item.element.isConnected) {
        itemsById.delete(id)
        continue
      }
      total++
      if (applyPreviewToItem(item)) matchedCount++
    }
    return { matchedCount, total }
  }

  registerTransportListener(
    transport.onSetRulePreview?.((preview) => (destroyed ? { matchedCount: 0, total: 0 } : applyRulePreview(preview))),
  )

  registerTransportListener(
    transport.onDataChanged(async (type) => {
      if (destroyed) return
      try {
        if (type === 'rules') {
          rules = await transport.getMergedRules(adapter.id)
          compiled = compileRules(rules)
          expandedIds.clear()
          reprocessAll()
        } else if (type === 'settings') {
          enabled = await transport.getFilterEnabled(adapter.id)
          if (!enabled) {
            aiBatchQueue.clear()
            viewportAiGate.clear()
          }
          reprocessAll()
        } else if (type === 'ai') {
          const nextAi = await transport.getAiConfig()
          if (nextAi.topicsSignature !== aiConfig.topicsSignature) {
            aiScoreCache.clear()
            aiBatchQueue.clear()
            aiExpandedIds.clear()
            viewportAiGate.clear()
          }
          aiConfig = nextAi
          aiPausedReason = null
          aiBackoffUntil = 0
          reprocessAll()
        }
      } catch {
        // Ignore transient messaging errors during extension reload
      }
    }),
  )

  const handlePageHide = (event: PageTransitionEvent) => {
    flushStatsNow()
    // Only permanently tear down when the page is truly unloading (NOT entering BFCache).
    if (!event.persisted) {
      dispose()
    }
  }

  const handlePageShow = (event: PageTransitionEvent) => {
    if (!event.persisted || destroyed || !initialized) return
    // Re-track any items whose in-flight AI requests were interrupted when entering BFCache,
    // while keeping existing aiScoreCache & aiExpandedIds intact for instant Show/Collapse.
    reprocessAll()
    transport
      .getInitData(adapter.id)
      .then((data) => {
        if (destroyed) return
        rules = data.rules
        compiled = compileRules(rules)
        enabled = data.enabled
        if (!enabled) {
          aiBatchQueue.clear()
          viewportAiGate.clear()
        }
        if (data.aiConfig.topicsSignature !== aiConfig.topicsSignature) {
          aiScoreCache.clear()
          aiBatchQueue.clear()
          aiExpandedIds.clear()
          viewportAiGate.clear()
        }
        aiConfig = data.aiConfig
        aiPausedReason = null
        aiBackoffUntil = 0
        reprocessAll()
      })
      .catch(() => {})
  }

  const dispose = () => {
    if (destroyed) return
    destroyed = true
    window.removeEventListener('pagehide', handlePageHide)
    window.removeEventListener('pageshow', handlePageShow)
    stopObserve?.()
    for (const stop of stopTransportListeners) {
      stop()
    }
    stopTransportListeners.length = 0
    if (statsTimer) {
      clearTimeout(statsTimer)
      statsTimer = null
    }
    aiBatchQueue.destroy()
    viewportAiGate.destroy()
  }

  window.addEventListener('pagehide', handlePageHide)
  window.addEventListener('pageshow', handlePageShow)

  init()
  return dispose
}
