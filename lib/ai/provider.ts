import { ApiError, classifyTweetsAi, reportAiFeedback as reportAiFeedbackApi } from '@/lib/api/filter-server'
import { getToken } from '@/lib/auth/token'
import { clearAiScoreCache, getAiScoreCacheByKeys, putAiScoreCacheEntries } from '@/lib/db'
import type { ReportAiFeedbackInput } from '@/lib/message'
import { getAiProviderCacheScope, normalizeByokEndpoint, resolveByokModel } from './byok'
import { buildWireTopic, canonicalizeWireTopic, computeAiPairCacheKey, normalizeAiTweetText } from './presets'
import { isQuotaExhaustedForTopics } from './quota'
import { clampEnabledCustomTopics, getAiSettings, getCachedAiUsage, hasActiveByok, setCachedAiUsage } from './settings'
import type {
  AiClassificationBatchResult,
  AiClassifyPlatform,
  AiFilterSettings,
  AiTopicConfig,
  AiUsageInfo,
  AiWireTopic,
  ClassifyAiBatchInput,
} from './types'

const MAX_L1_CACHE_ENTRIES = 10_000
const MAX_FAILED_PAIR_COOLDOWN_ENTRIES = 1_000
const FAILED_451_PAIR_COOLDOWN_MS = 30 * 60 * 1000

/** Escalating backoff schedules for shared-server upstream failures (Issue #15). */
export const AI_UPSTREAM_451_BACKOFF_MS = [60_000, 300_000, 900_000, 1_800_000] as const
export const AI_UPSTREAM_BUDGET_BACKOFF_MS = [300_000, 900_000, 1_800_000] as const
export const AI_UPSTREAM_TRANSIENT_BACKOFF_MS = [5_000, 15_000, 60_000, 300_000] as const

interface UpstreamBackoffState {
  consecutive451Count: number
  consecutiveTransientCount: number
  cooldownUntil: number
  lastErrorCode?: string
  lastErrorMessage?: string
}

const upstreamBackoff: UpstreamBackoffState = {
  consecutive451Count: 0,
  consecutiveTransientCount: 0,
  cooldownUntil: 0,
}

/**
 * Short-term suppression map for individual (text, topic) cache keys that returned HTTP 451
 * in a single-item request, preventing repeated retries when virtualized feeds remount the same post.
 */
const failed451PairCooldown = new Map<string, number>()

function isPairIn451Cooldown(key: string, now: number): boolean {
  const until = failed451PairCooldown.get(key)
  if (until === undefined) return false
  if (now >= until) {
    failed451PairCooldown.delete(key)
    return false
  }
  return true
}

function markPair451Cooldown(key: string, now: number): void {
  if (failed451PairCooldown.has(key)) {
    failed451PairCooldown.delete(key)
  } else if (failed451PairCooldown.size >= MAX_FAILED_PAIR_COOLDOWN_ENTRIES) {
    const oldestKey = failed451PairCooldown.keys().next().value
    if (oldestKey) failed451PairCooldown.delete(oldestKey)
  }
  failed451PairCooldown.set(key, now + FAILED_451_PAIR_COOLDOWN_MS)
}

export function resetAiUpstreamBackoff(): void {
  upstreamBackoff.consecutive451Count = 0
  upstreamBackoff.consecutiveTransientCount = 0
  upstreamBackoff.cooldownUntil = 0
  upstreamBackoff.lastErrorCode = undefined
  upstreamBackoff.lastErrorMessage = undefined
  failed451PairCooldown.clear()
}

function recordUpstreamBackoff(errorCode: string, errorMessage: string, now: number = Date.now()): number {
  let delayMs: number
  if (errorCode === 'AI_UPSTREAM_451') {
    const idx = Math.min(upstreamBackoff.consecutive451Count, AI_UPSTREAM_451_BACKOFF_MS.length - 1)
    delayMs = AI_UPSTREAM_451_BACKOFF_MS[idx]!
    upstreamBackoff.consecutive451Count++
    upstreamBackoff.consecutiveTransientCount = 0
  } else if (errorCode === 'AI_BUDGET_PAUSED') {
    const idx = Math.min(upstreamBackoff.consecutiveTransientCount, AI_UPSTREAM_BUDGET_BACKOFF_MS.length - 1)
    delayMs = AI_UPSTREAM_BUDGET_BACKOFF_MS[idx]!
    upstreamBackoff.consecutiveTransientCount++
  } else {
    const idx = Math.min(upstreamBackoff.consecutiveTransientCount, AI_UPSTREAM_TRANSIENT_BACKOFF_MS.length - 1)
    delayMs = AI_UPSTREAM_TRANSIENT_BACKOFF_MS[idx]!
    upstreamBackoff.consecutiveTransientCount++
  }
  upstreamBackoff.cooldownUntil = now + delayMs
  upstreamBackoff.lastErrorCode = errorCode
  upstreamBackoff.lastErrorMessage = errorMessage
  return delayMs
}

/**
 * L1 in-memory LRU cache keyed by sha256(normalizedText + "::" + canonicalTopicSpec) -> score.
 */
const localScoreCache = new Map<string, number>()

/**
 * In-flight request deduplication map keyed by sha256(normalizedText + "::" + canonicalTopicSpec).
 * Coalesces concurrent requests for identical (text, topic) pairs across open tabs or tester clicks.
 */
const inFlightByCacheKey = new Map<string, Promise<number | undefined>>()

function getL1Score(key: string): number | undefined {
  const hit = localScoreCache.get(key)
  if (hit !== undefined) {
    localScoreCache.delete(key)
    localScoreCache.set(key, hit)
  }
  return hit
}

function setL1Score(key: string, score: number): void {
  if (localScoreCache.has(key)) {
    localScoreCache.delete(key)
  } else if (localScoreCache.size >= MAX_L1_CACHE_ENTRIES) {
    const oldestKey = localScoreCache.keys().next().value
    if (oldestKey) localScoreCache.delete(oldestKey)
  }
  localScoreCache.set(key, score)
}

export function clearLocalAiScoreCache(): void {
  localScoreCache.clear()
  resetAiUpstreamBackoff()
  clearAiScoreCache().catch(() => {})
}

function buildTypeSafeQuestionSpec(postId: string, topic: AiWireTopic): Record<string, unknown> {
  const instructions = topic.instructions.includes('{post}')
    ? topic.instructions.replaceAll('{post}', `post ${postId}`)
    : `For post ${postId}: ${topic.instructions}`

  if (!topic.criteria?.true && !topic.criteria?.false) {
    return { type: 'noul', instructions }
  }

  const criteria: Record<string, string> = {}
  if (topic.criteria.true) criteria.true = topic.criteria.true
  if (topic.criteria.false) criteria.false = topic.criteria.false
  return { type: 'noul', instructions, criteria }
}

export interface ProviderClassifyResponse {
  scores: Array<Record<string, number>>
  usage?: AiUsageInfo
  quotaExhausted?: boolean
  authRequired?: boolean
  error?: string
  errorCode?: string
  retryAfterMs?: number
}

export interface ProviderClassifyOptions {
  /** Skip shared-server upstream backoff (used for explicit manual Tests in Options UI). */
  bypassBackoff?: boolean
}

export interface AiClassifierProvider {
  classify(
    texts: string[],
    topics: AiWireTopic[],
    platform?: AiClassifyPlatform,
    options?: ProviderClassifyOptions,
  ): Promise<ProviderClassifyResponse>
}

function extractUpstreamErrorDetail(rawText: string): string {
  const trimmed = rawText.trim()
  if (!trimmed) return ''
  try {
    const parsed = JSON.parse(trimmed) as { error?: { message?: unknown } | unknown; message?: unknown }
    if (parsed && typeof parsed === 'object') {
      if (
        parsed.error &&
        typeof parsed.error === 'object' &&
        typeof (parsed.error as { message?: unknown }).message === 'string'
      ) {
        const msg = (parsed.error as { message: string }).message.trim()
        if (msg) return msg.slice(0, 120)
      }
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim().slice(0, 120)
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim().slice(0, 120)
      }
    }
  } catch {
    // Non-JSON response body
  }
  return trimmed.slice(0, 120)
}

export interface ByokTypeSafeProviderOptions {
  endpoint?: string
  model?: string
  fetchFn?: typeof fetch
}

export class ByokTypeSafeProvider implements AiClassifierProvider {
  private endpoint?: string
  private model?: string
  private fetchFn?: typeof fetch

  constructor(
    private apiKey: string,
    optionsOrFetchFn?: typeof fetch | ByokTypeSafeProviderOptions,
  ) {
    if (typeof optionsOrFetchFn === 'function') {
      this.fetchFn = optionsOrFetchFn
    } else if (optionsOrFetchFn) {
      this.endpoint = optionsOrFetchFn.endpoint
      this.model = optionsOrFetchFn.model
      this.fetchFn = optionsOrFetchFn.fetchFn
    }
  }

  async classify(
    texts: string[],
    topics: AiWireTopic[],
    _platform?: AiClassifyPlatform,
  ): Promise<ProviderClassifyResponse> {
    const resolvedEndpoint = normalizeByokEndpoint(this.endpoint)
    if (!resolvedEndpoint.ok) {
      return { scores: [], error: resolvedEndpoint.error, errorCode: 'AI_INVALID_ENDPOINT' }
    }
    const model = resolveByokModel(this.model)
    const posts = texts.map((text, idx) => ({ id: `p${idx}`, text: normalizeAiTweetText(text) }))

    const questions: Record<string, Record<string, unknown>> = {}
    for (const post of posts) {
      for (const topic of topics) {
        questions[`${post.id}__${topic.id}`] = buildTypeSafeQuestionSpec(post.id, topic)
      }
    }

    const doFetch = this.fetchFn ?? fetch
    let res: Response
    try {
      res = await doFetch(resolvedEndpoint.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          state: { posts },
          questions,
        }),
      })
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Network error'
      return {
        scores: [],
        error: `Could not reach ${resolvedEndpoint.host}: ${detail}`,
        errorCode: 'AI_NETWORK_ERROR',
      }
    }

    if (res.status === 401) {
      return {
        scores: [],
        error: resolvedEndpoint.isDefault ? 'Invalid TypeSafe API key' : `Invalid API key for ${resolvedEndpoint.host}`,
      }
    }
    if (res.status === 403) {
      const rawDetail = await res.text().catch(() => '')
      const detail = extractUpstreamErrorDetail(rawDetail)
      const prefix = resolvedEndpoint.isDefault
        ? 'TypeSafe API access denied'
        : `Access denied by ${resolvedEndpoint.host}`
      return {
        scores: [],
        error: detail ? `${prefix} (403): ${detail}` : `${prefix} (403)`,
        errorCode: 'AI_UPSTREAM_403',
      }
    }
    if (!res.ok) {
      const rawDetail = await res.text().catch(() => '')
      const detail = extractUpstreamErrorDetail(rawDetail)
      const errorCode = res.status === 451 ? 'AI_UPSTREAM_451' : `AI_UPSTREAM_${res.status}`
      const prefix = resolvedEndpoint.isDefault ? 'TypeSafe API error' : `API error from ${resolvedEndpoint.host}`
      return {
        scores: [],
        error: detail ? `${prefix} (${res.status}): ${detail}` : `${prefix} (${res.status})`,
        errorCode,
      }
    }

    let json: unknown
    try {
      json = await res.json()
    } catch {
      return {
        scores: [],
        error: `Invalid JSON response from ${resolvedEndpoint.host}`,
        errorCode: 'AI_INVALID_RESPONSE',
      }
    }

    const maybeAnswers = json && typeof json === 'object' ? (json as { answers?: unknown }).answers : undefined
    if (!maybeAnswers || typeof maybeAnswers !== 'object' || Array.isArray(maybeAnswers)) {
      return {
        scores: [],
        error: `Unexpected response format from ${resolvedEndpoint.host} (missing answers)`,
        errorCode: 'AI_INVALID_RESPONSE',
      }
    }

    const answers = maybeAnswers as Record<string, { type?: string; noul?: number } | undefined>
    const scores: Array<Record<string, number>> = posts.map((post) => {
      const row: Record<string, number> = {}
      for (const topic of topics) {
        const raw = answers[`${post.id}__${topic.id}`]?.noul
        row[topic.id] = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
      }
      return row
    })

    return { scores }
  }
}

export class SharedServerProvider implements AiClassifierProvider {
  async classify(
    texts: string[],
    topics: AiWireTopic[],
    platform: AiClassifyPlatform = 'unknown',
    options?: ProviderClassifyOptions,
  ): Promise<ProviderClassifyResponse> {
    const token = await getToken()
    if (!token) {
      return { scores: [], authRequired: true }
    }

    // Short-circuit if we already know today's remaining credits cannot cover even 1 post for these topics
    const cachedUsage = await getCachedAiUsage()
    if (isQuotaExhaustedForTopics(cachedUsage, topics.length)) {
      return { scores: [], usage: cachedUsage!, quotaExhausted: true }
    }

    const now = Date.now()
    if (!options?.bypassBackoff && upstreamBackoff.cooldownUntil > now) {
      return {
        scores: [],
        error: upstreamBackoff.lastErrorMessage ?? 'AI classification provider temporarily unavailable',
        errorCode: upstreamBackoff.lastErrorCode,
        retryAfterMs: upstreamBackoff.cooldownUntil - now,
      }
    }

    try {
      const response = await classifyTweetsAi({
        texts: texts.map(normalizeAiTweetText),
        topics,
        platform,
      })

      resetAiUpstreamBackoff()
      await setCachedAiUsage(response.usage)
      return {
        scores: response.scores,
        usage: response.usage,
        quotaExhausted: response.quotaExhausted,
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          return { scores: [], authRequired: true }
        }
        if (err.status === 429 && (err.code === 'AI_QUOTA_EXCEEDED' || err.code === 'AI_TOKEN_CAP_EXCEEDED')) {
          const usage = (err.details as { usage?: AiUsageInfo } | undefined)?.usage
          if (usage) await setCachedAiUsage(usage)
          return { scores: [], usage, quotaExhausted: true }
        }
        const errorCode = err.code ?? (err.status === 451 ? 'AI_UPSTREAM_451' : `HTTP_${err.status}`)
        if (err.status === 451 || err.status >= 500 || errorCode === 'AI_UPSTREAM_451') {
          const retryAfterMs = recordUpstreamBackoff(errorCode, err.message)
          return { scores: [], error: err.message, errorCode, retryAfterMs }
        }
        return { scores: [], error: err.message, errorCode }
      }
      const message = err instanceof Error ? err.message : 'Classification failed'
      const retryAfterMs = recordUpstreamBackoff('AI_NETWORK_ERROR', message)
      return { scores: [], error: message, errorCode: 'AI_NETWORK_ERROR', retryAfterMs }
    }
  }
}

export function resolveAiProvider(settings: AiFilterSettings): AiClassifierProvider {
  if (settings.useByok && settings.byokApiKey.trim().length > 0) {
    return new ByokTypeSafeProvider(settings.byokApiKey.trim(), {
      endpoint: settings.byokEndpoint,
      model: settings.byokModel,
    })
  }
  return new SharedServerProvider()
}

/**
 * Classify a batch of items using the currently configured provider (BYOK or shared server),
 * backed by a content-addressed two-level cache + in-flight Promise coalescing keyed by
 * sha256(normalizedText :: canonicalTopicSpec):
 * - L1: in-memory LRU in the background service worker
 * - L2: IndexedDB `ai-score-cache` with 7-day TTL
 * - In-flight: `inFlightByCacheKey` coalesces concurrent tab requests for the same key
 *
 * Only uncached (text, topic) pairs are sent upstream, and item IDs are never transmitted.
 */
export async function classifyBatchInBackground(
  input: ClassifyAiBatchInput,
  platformOverride?: AiClassifyPlatform,
): Promise<AiClassificationBatchResult> {
  const tweets = Array.isArray(input) ? input : input.items
  const platform: AiClassifyPlatform = Array.isArray(input)
    ? (platformOverride ?? 'unknown')
    : (input.platform ?? platformOverride ?? 'unknown')

  const settings = await getAiSettings()
  const effectiveTopics = hasActiveByok(settings) ? settings.topics : clampEnabledCustomTopics(settings.topics).topics
  const enabledTopics = effectiveTopics.filter((t) => t.enabled)

  if (enabledTopics.length === 0 || tweets.length === 0) {
    return { results: {} }
  }

  const wireTopics = enabledTopics.map((topic) => {
    const wire = buildWireTopic(topic)
    return { topic, wire, canonical: canonicalizeWireTopic(wire) }
  })

  type Pair = {
    tweetId: string
    text: string
    topicId: string
    wire: AiWireTopic
    cacheKey: string
  }

  const results: Record<string, Record<string, number>> = {}
  const missedL1: Pair[] = []

  // Compute unique (normalizedText, canonicalTopic) SHA-256 keys in parallel instead of sequentially
  const rawHashInputs = new Map<string, { normalized: string; canonical: string; key: string }>()
  const pendingLookups: Array<{ tweetId: string; normalized: string; wire: AiWireTopic; rawKey: string }> = []
  for (const tweet of tweets) {
    const normalized = normalizeAiTweetText(tweet.text)
    if (!normalized) continue
    results[tweet.id] = {}
    for (const { wire, canonical } of wireTopics) {
      const rawKey = `${normalized}\0${canonical}`
      if (!rawHashInputs.has(rawKey)) {
        rawHashInputs.set(rawKey, { normalized, canonical, key: '' })
      }
      pendingLookups.push({ tweetId: tweet.id, normalized, wire, rawKey })
    }
  }
  const providerScope = getAiProviderCacheScope(settings)
  const uniqueEntries = Array.from(rawHashInputs.values())
  const computedKeys = await Promise.all(
    uniqueEntries.map((e) => computeAiPairCacheKey(e.normalized, e.canonical, providerScope)),
  )
  for (let i = 0; i < uniqueEntries.length; i++) {
    uniqueEntries[i]!.key = computedKeys[i]!
  }

  for (const item of pendingLookups) {
    const cacheKey = rawHashInputs.get(item.rawKey)!.key
    const hit = getL1Score(cacheKey)
    if (hit !== undefined) {
      results[item.tweetId]![item.wire.id] = hit
    } else {
      missedL1.push({
        tweetId: item.tweetId,
        text: item.normalized,
        topicId: item.wire.id,
        wire: item.wire,
        cacheKey,
      })
    }
  }

  if (missedL1.length === 0) {
    return { results }
  }

  // L2 IndexedDB lookup (7-day retention)
  const uncached: Pair[] = []
  try {
    const idbHits = await getAiScoreCacheByKeys(missedL1.map((p) => p.cacheKey))
    for (const pair of missedL1) {
      const hit = idbHits.get(pair.cacheKey)
      if (hit !== undefined) {
        results[pair.tweetId]![pair.topicId] = hit
        setL1Score(pair.cacheKey, hit)
      } else {
        uncached.push(pair)
      }
    }
  } catch (err) {
    console.warn('[Twitter Filter] Failed to read AI score cache from IndexedDB:', err)
    uncached.push(...missedL1)
  }

  if (uncached.length === 0) {
    return { results }
  }

  // Skip pairs that recently triggered a single-item 451 refusal
  const now = Date.now()
  const eligibleUncached = uncached.filter((pair) => !isPairIn451Cooldown(pair.cacheKey, now))
  if (eligibleUncached.length === 0) {
    for (const [tweetId, topicScores] of Object.entries(results)) {
      if (Object.keys(topicScores).length === 0) delete results[tweetId]
    }
    return { results }
  }

  // Synchronously partition against inFlightByCacheKey BEFORE yielding to any await
  const waitingPairs: Array<{ pair: Pair; promise: Promise<number | undefined> }> = []
  const freshPairs: Pair[] = []
  for (const pair of eligibleUncached) {
    const existing = inFlightByCacheKey.get(pair.cacheKey)
    if (existing) {
      waitingPairs.push({ pair, promise: existing })
    } else {
      freshPairs.push(pair)
    }
  }

  let providerRes: ProviderClassifyResponse | undefined

  if (freshPairs.length > 0) {
    const resolvers = new Map<string, (score: number | undefined) => void>()
    const textToIdx = new Map<string, number>()
    const uniqueTexts: string[] = []
    const topicMap = new Map<string, AiWireTopic>()

    for (const pair of freshPairs) {
      if (!resolvers.has(pair.cacheKey)) {
        let resolveKey!: (score: number | undefined) => void
        const promise = new Promise<number | undefined>((resolve) => {
          resolveKey = resolve
        })
        resolvers.set(pair.cacheKey, resolveKey)
        inFlightByCacheKey.set(pair.cacheKey, promise)
      }
      if (!textToIdx.has(pair.text)) {
        textToIdx.set(pair.text, uniqueTexts.length)
        uniqueTexts.push(pair.text)
      }
      if (!topicMap.has(pair.topicId)) {
        topicMap.set(pair.topicId, pair.wire)
      }
    }

    const resolvedByKey = new Map<string, number>()
    try {
      const provider = resolveAiProvider(settings)
      providerRes = await provider.classify(uniqueTexts, Array.from(topicMap.values()), platform)

      if (providerRes.errorCode === 'AI_UPSTREAM_451' && uniqueTexts.length === 1) {
        const failedAt = Date.now()
        for (const pair of freshPairs) {
          markPair451Cooldown(pair.cacheKey, failedAt)
        }
      }

      const toPersistMap = new Map<string, number>()
      for (const pair of freshPairs) {
        const idx = textToIdx.get(pair.text)!
        const score = providerRes.scores[idx]?.[pair.topicId]
        if (typeof score === 'number' && Number.isFinite(score)) {
          results[pair.tweetId]![pair.topicId] = score
          setL1Score(pair.cacheKey, score)
          toPersistMap.set(pair.cacheKey, score)
          resolvedByKey.set(pair.cacheKey, score)
        }
      }

      if (toPersistMap.size > 0) {
        const entries = Array.from(toPersistMap.entries()).map(([key, score]) => ({ key, score }))
        putAiScoreCacheEntries(entries).catch((err) => {
          console.warn('[Twitter Filter] Failed to write AI score cache to IndexedDB:', err)
        })
      }
    } finally {
      for (const [cacheKey, resolve] of resolvers.entries()) {
        inFlightByCacheKey.delete(cacheKey)
        resolve(resolvedByKey.get(cacheKey))
      }
    }
  }

  if (waitingPairs.length > 0) {
    await Promise.all(
      waitingPairs.map(async ({ pair, promise }) => {
        const score = await promise
        if (typeof score === 'number' && Number.isFinite(score)) {
          results[pair.tweetId]![pair.topicId] = score
        }
      }),
    )
  }

  // Strip tweets that received no scores at all (e.g. quota clamped partial batch)
  for (const [tweetId, topicScores] of Object.entries(results)) {
    if (Object.keys(topicScores).length === 0) {
      delete results[tweetId]
    }
  }

  return {
    results,
    usage: providerRes?.usage,
    quotaExhausted: providerRes?.quotaExhausted,
    authRequired: providerRes?.authRequired,
    error: providerRes?.error,
    errorCode: providerRes?.errorCode,
    retryAfterMs: providerRes?.retryAfterMs,
  }
}

/**
 * Run a one-off classification of a sample post against a single topic (for the Options UI tester),
 * reusing L1/L2 caches and in-flight coalescing so repeated clicks do not burn daily quota.
 */
export async function testSingleTweetWithAi(
  text: string,
  topic: AiTopicConfig,
  settings?: AiFilterSettings,
): Promise<{ score: number; usage?: AiUsageInfo; error?: string; authRequired?: boolean; quotaExhausted?: boolean }> {
  const normalized = normalizeAiTweetText(text)
  if (!normalized) {
    return { score: 0 }
  }

  const effectiveSettings = settings ?? (await getAiSettings())
  const providerScope = getAiProviderCacheScope(effectiveSettings)
  const wire = buildWireTopic(topic)
  const canonical = canonicalizeWireTopic(wire)
  const cacheKey = await computeAiPairCacheKey(normalized, canonical, providerScope)

  // 1. L1 in-memory cache
  const l1Hit = getL1Score(cacheKey)
  if (l1Hit !== undefined) {
    const cachedUsage = await getCachedAiUsage().catch(() => null)
    return { score: l1Hit, ...(cachedUsage ? { usage: cachedUsage } : {}) }
  }

  // 2. L2 IndexedDB cache
  try {
    const idbHits = await getAiScoreCacheByKeys([cacheKey])
    const l2Hit = idbHits.get(cacheKey)
    if (l2Hit !== undefined) {
      setL1Score(cacheKey, l2Hit)
      const cachedUsage = await getCachedAiUsage().catch(() => null)
      return { score: l2Hit, ...(cachedUsage ? { usage: cachedUsage } : {}) }
    }
  } catch (err) {
    console.warn('[Twitter Filter] Failed to read AI score cache from IndexedDB:', err)
  }

  // 3. Coalesce if already in flight
  const existingInFlight = inFlightByCacheKey.get(cacheKey)
  if (existingInFlight) {
    const inflightScore = await existingInFlight
    if (typeof inflightScore === 'number' && Number.isFinite(inflightScore)) {
      const cachedUsage = await getCachedAiUsage().catch(() => null)
      return { score: inflightScore, ...(cachedUsage ? { usage: cachedUsage } : {}) }
    }
  }

  let resolveInFlight!: (score: number | undefined) => void
  const inflightPromise = new Promise<number | undefined>((resolve) => {
    resolveInFlight = resolve
  })
  inFlightByCacheKey.set(cacheKey, inflightPromise)

  let resolvedScore: number | undefined
  try {
    const provider = resolveAiProvider(effectiveSettings)
    const res = await provider.classify([normalized], [wire], 'test', { bypassBackoff: true })
    if (res.authRequired) return { score: 0, authRequired: true }
    if (res.quotaExhausted && res.scores.length === 0) {
      return { score: 0, quotaExhausted: true, usage: res.usage }
    }
    if (res.error) return { score: 0, error: res.error }

    const rawScore = res.scores[0]?.[wire.id]
    if (typeof rawScore === 'number' && Number.isFinite(rawScore)) {
      resolvedScore = rawScore
      setL1Score(cacheKey, rawScore)
      putAiScoreCacheEntries([{ key: cacheKey, score: rawScore }]).catch((err) => {
        console.warn('[Twitter Filter] Failed to write AI score cache to IndexedDB:', err)
      })
    }

    return {
      score: resolvedScore ?? 0,
      usage: res.usage,
      quotaExhausted: res.quotaExhausted,
    }
  } finally {
    inFlightByCacheKey.delete(cacheKey)
    resolveInFlight(resolvedScore)
  }
}

/**
 * Batch-classify up to 20 sample texts against a single draft AI topic for live page preview.
 */
export async function previewTopicOnTexts(
  texts: string[],
  topic: AiTopicConfig,
  platform: AiClassifyPlatform = 'test',
): Promise<{ scores: number[]; authRequired?: boolean; quotaExhausted?: boolean; error?: string }> {
  const normalized = texts.slice(0, 20).map(normalizeAiTweetText)
  if (normalized.length === 0) return { scores: [] }
  const wire = buildWireTopic(topic)
  const settings = await getAiSettings()
  const provider = resolveAiProvider(settings)
  const res = await provider.classify(normalized, [wire], platform, { bypassBackoff: true })
  if (res.authRequired) return { scores: [], authRequired: true }
  if (res.quotaExhausted && res.scores.length === 0) return { scores: [], quotaExhausted: true }
  if (res.error) return { scores: [], error: res.error }
  return {
    scores: res.scores.map((row) => {
      const s = row?.[wire.id]
      return typeof s === 'number' && Number.isFinite(s) ? s : 0
    }),
  }
}

/**
 * Send anonymized false-positive ("Wrong") telemetry to the shared filter-server for quality analysis.
 * Strictly skipped for BYOK users (who opt out of the shared server) and unauthenticated users.
 * Expects `preClickSettings` captured BEFORE `addTopicNegativeExample` so `topicKind` reflects
 * the exact preset/custom spec that produced the reported score.
 */
export async function reportAiFeedbackInBackground(
  input: ReportAiFeedbackInput,
  options?: {
    preClickSettings?: AiFilterSettings
    getTokenFn?: () => Promise<string | null>
    sendFeedbackFn?: typeof reportAiFeedbackApi
    extensionVersion?: string
  },
): Promise<boolean> {
  const settings = options?.preClickSettings ?? (await getAiSettings())
  if (hasActiveByok(settings)) {
    return false
  }
  const token = await (options?.getTokenFn ?? getToken)()
  if (!token) {
    return false
  }
  const topic = settings.topics.find((t) => t.id === input.topicId)
  if (!topic) {
    return false
  }
  const normalizedText = normalizeAiTweetText(input.aiText ?? input.tweetText)
  if (!normalizedText) {
    return false
  }

  const wireTopic = buildWireTopic(topic)
  const extensionVersion =
    options?.extensionVersion ??
    (typeof browser !== 'undefined' && typeof browser.runtime?.getManifest === 'function'
      ? browser.runtime.getManifest().version
      : undefined)

  const sendFeedback = options?.sendFeedbackFn ?? reportAiFeedbackApi
  await sendFeedback({
    platform: input.platform ?? 'unknown',
    topic: wireTopic,
    text: normalizedText,
    score: typeof input.score === 'number' && Number.isFinite(input.score) ? input.score : topic.threshold,
    threshold:
      typeof input.threshold === 'number' && Number.isFinite(input.threshold) ? input.threshold : topic.threshold,
    wasExpanded: Boolean(input.wasExpanded),
    extensionVersion,
  })
  return true
}
