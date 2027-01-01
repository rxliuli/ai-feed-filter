import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  AI_SCORE_CACHE_TTL_MS,
  cleanupExpiredAiScoreCache,
  clearAiScoreCache,
  getAiScoreCacheByKeys,
  putAiScoreCacheEntries,
} from '@/lib/db'
import { setToken } from '@/lib/auth/token'
import {
  buildWireTopic,
  canonicalizeWireTopic,
  computeAiPairCacheKey,
  createDefaultAiSettings,
  normalizeAiTweetText,
} from './presets'
import {
  AI_UPSTREAM_451_BACKOFF_MS,
  classifyBatchInBackground,
  clearLocalAiScoreCache,
  resetAiUpstreamBackoff,
  testSingleTweetWithAi,
} from './provider'
import { saveAiSettings, setCachedAiUsage } from './settings'

describe('AI score IndexedDB cache — content-addressed hash(text + topic) with 7-day TTL', () => {
  beforeEach(async () => {
    await clearAiScoreCache()
  })

  it('persists and retrieves scores by hash(normalizedText + topic) and isolates different topics', async () => {
    const settings = createDefaultAiSettings()
    const politics = settings.topics.find((t) => t.id === 'politics')!
    const crypto = settings.topics.find((t) => t.id === 'crypto')!

    const text = normalizeAiTweetText('  The senate voted on the new tariff bill today.  ')
    const kPolitics = await computeAiPairCacheKey(text, canonicalizeWireTopic(buildWireTopic(politics)))
    const kCrypto = await computeAiPairCacheKey(text, canonicalizeWireTopic(buildWireTopic(crypto)))

    expect(kPolitics).not.toBe(kCrypto)

    const now = 1_700_000_000_000
    await putAiScoreCacheEntries(
      [
        { key: kPolitics, score: 0.96 },
        { key: kCrypto, score: 0.02 },
      ],
      AI_SCORE_CACHE_TTL_MS,
      now,
    )

    // Same text with extra whitespace produces the identical cache key (dedup across tweetIds)
    const sameTextKey = await computeAiPairCacheKey(
      normalizeAiTweetText('The senate   voted on the new tariff bill today.'),
      canonicalizeWireTopic(buildWireTopic(politics)),
    )
    expect(sameTextKey).toBe(kPolitics)

    const hits = await getAiScoreCacheByKeys([sameTextKey, kCrypto, 'nonexistent'], now + 1000)
    expect(hits.get(sameTextKey)).toBe(0.96)
    expect(hits.get(kCrypto)).toBe(0.02)
    expect(hits.has('nonexistent')).toBe(false)
  })

  it('produces a new cache key only for the topic whose negativeExamples changed', async () => {
    const settings = createDefaultAiSettings()
    const politics = settings.topics.find((t) => t.id === 'politics')!
    const text = normalizeAiTweetText('City council approved a new bike lane.')

    const beforeKey = await computeAiPairCacheKey(text, canonicalizeWireTopic(buildWireTopic(politics)))
    const afterKey = await computeAiPairCacheKey(
      text,
      canonicalizeWireTopic(buildWireTopic({ ...politics, negativeExamples: ['Local park updates'] })),
    )
    expect(beforeKey).not.toBe(afterKey)
  })

  it('ignores expired entries on read and purges only expired entries on cleanup', async () => {
    const t0 = 1_700_000_000_000
    await putAiScoreCacheEntries([{ key: 'k-old', score: 0.9 }], 1000, t0)
    await putAiScoreCacheEntries([{ key: 'k-fresh', score: 0.1 }], AI_SCORE_CACHE_TTL_MS, t0)

    const later = t0 + 5000
    const hits = await getAiScoreCacheByKeys(['k-old', 'k-fresh'], later)
    expect(hits.has('k-old')).toBe(false)
    expect(hits.get('k-fresh')).toBe(0.1)

    const deleted = await cleanupExpiredAiScoreCache(later)
    expect(deleted).toBe(1)

    const afterCleanup = await getAiScoreCacheByKeys(['k-fresh'], later)
    expect(afterCleanup.get('k-fresh')).toBe(0.1)
  })

  it('clears all entries via clearAiScoreCache', async () => {
    await putAiScoreCacheEntries([{ key: 'k1', score: 0.8 }])
    await clearAiScoreCache()
    const hits = await getAiScoreCacheByKeys(['k1'])
    expect(hits.size).toBe(0)
  })
})

function createMemoryBrowserStorage() {
  const store = new Map<string, unknown>()
  return {
    local: {
      get: vi.fn(async (keys?: string | string[] | null) => {
        if (!keys) return Object.fromEntries(store.entries())
        const list = Array.isArray(keys) ? keys : [keys]
        const out: Record<string, unknown> = {}
        for (const k of list) {
          if (store.has(k)) out[k] = store.get(k)
        }
        return out
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) {
          store.set(k, structuredClone(v))
        }
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys]
        for (const k of list) store.delete(k)
      }),
    },
  }
}

describe('Client Phase 1 — inFlightByCacheKey dedup, testSingleTweetWithAi cache reuse & platform pass-through', () => {
  beforeEach(async () => {
    ;(globalThis as any).browser = { storage: createMemoryBrowserStorage() }
    clearLocalAiScoreCache()
    await clearAiScoreCache()
  })

  it('deduplicates concurrent classifyBatchInBackground calls for the same (text, topic) via inFlightByCacheKey', async () => {
    await setToken('tok_client_dedup')
    const base = createDefaultAiSettings()
    await saveAiSettings({
      ...base,
      topics: base.topics.map((t) => (t.id === 'politics' ? { ...t, enabled: true } : t)),
    })

    const capturedPayloads: any[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input: any, init: any) => {
      const body = JSON.parse(init.body)
      capturedPayloads.push(body)
      await new Promise((r) => setTimeout(r, 40))
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            scores: body.texts.map(() => ({ politics: 0.93 })),
            usage: {
              used: body.texts.length,
              limit: 1000,
              remaining: 1000 - body.texts.length,
              resetAt: '2099-01-01T00:00:00.000Z',
            },
            quotaExhausted: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    try {
      // Also verify concurrent legacy array calls deduplicate via inFlightByCacheKey
      const [resTab1, resTab2] = await Promise.all([
        classifyBatchInBackground([{ id: 'reddit:t3_same', text: 'Breaking election debate tonight' }]),
        classifyBatchInBackground([{ id: 'x:999', text: '  Breaking   election debate tonight  ' }]),
      ])

      // Only 1 upstream request should have fired across both concurrent tabs!
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(resTab1.results['reddit:t3_same']).toEqual({ politics: 0.93 })
      expect(resTab2.results['x:999']).toEqual({ politics: 0.93 })

      // And ClassifyAiBatchRequest object form passes platform through to /api/ai/classify
      const resReddit = await classifyBatchInBackground({
        items: [{ id: 'reddit:t3_other', text: 'Another distinct senate hearing update' }],
        platform: 'reddit',
      })
      expect(resReddit.results['reddit:t3_other']).toEqual({ politics: 0.93 })
      expect(capturedPayloads[1]?.platform).toBe('reddit')
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('reuses L1 and L2 IndexedDB cache in testSingleTweetWithAi and sends platform="test" on cache miss', async () => {
    await setToken('tok_tester_cache')
    const settings = createDefaultAiSettings()
    const politics = settings.topics.find((t) => t.id === 'politics')!

    const capturedPayloads: any[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input: any, init: any) => {
      const body = JSON.parse(init.body)
      capturedPayloads.push(body)
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            scores: [{ politics: 0.87 }],
            usage: { used: 1, limit: 1000, remaining: 999, resetAt: '2099-01-01T00:00:00.000Z' },
            quotaExhausted: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    try {
      // 1st test click: misses L1/L2 -> calls upstream with platform = 'test'
      const first = await testSingleTweetWithAi('Senate committee vote scheduled tomorrow', politics, settings)
      expect(first.score).toBe(0.87)
      expect(fetchSpy).toHaveBeenCalledTimes(1)

      // 2nd test click on identical text+topic: hits L1 cache -> 0 extra upstream calls
      const second = await testSingleTweetWithAi('  Senate committee   vote scheduled tomorrow ', politics, settings)
      expect(second.score).toBe(0.87)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(capturedPayloads[0]?.platform).toBe('test')

      // Seed an L2-only entry (simulating background worker restart where L1 is empty but IndexedDB retained entry)
      clearLocalAiScoreCache()
      await clearAiScoreCache()
      const l2Text = 'Pre-cached L2 sample tweet about congress'
      const l2Key = await computeAiPairCacheKey(
        normalizeAiTweetText(l2Text),
        canonicalizeWireTopic(buildWireTopic(politics)),
      )
      await putAiScoreCacheEntries([{ key: l2Key, score: 0.64 }])

      const third = await testSingleTweetWithAi(l2Text, politics, settings)
      expect(third.score).toBe(0.64)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('short-circuits cached credits per active topic count (blocks 8 topics at 5 credits, allows 1 topic)', async () => {
    await setToken('tok_weighted_shortcircuit')
    await setCachedAiUsage({
      used: 998,
      limit: 1000,
      remaining: 2,
      resetAt: '2099-01-01T00:00:00.000Z',
      credits: {
        used: 2995,
        limit: 3000,
        remaining: 5,
        baseCostPerPost: 2,
        costPerTopic: 1,
      },
    })

    const base = createDefaultAiSettings()
    // Enable all 8 built-in topics (cost = 10 credits/post > 5 remaining)
    await saveAiSettings({
      ...base,
      topics: base.topics.map((t) => ({ ...t, enabled: true })),
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            scores: [{ politics: 0.88 }],
            usage: {
              used: 1000,
              limit: 1000,
              remaining: 0,
              resetAt: '2099-01-01T00:00:00.000Z',
              credits: {
                used: 2998,
                limit: 3000,
                remaining: 2,
                baseCostPerPost: 2,
                costPerTopic: 1,
              },
            },
            quotaExhausted: true,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    try {
      // With 8 topics enabled and 5 credits left -> local short-circuit, zero network calls
      const blocked8 = await classifyBatchInBackground({
        items: [{ id: 'x:short1', text: 'Should be blocked locally with 8 topics enabled' }],
        platform: 'x',
      })
      expect(blocked8.quotaExhausted).toBe(true)
      expect(blocked8.results).toEqual({})
      expect(fetchSpy).toHaveBeenCalledTimes(0)

      // Disable 7 topics, keep only 1 (cost = 3 credits/post <= 5 remaining) -> reaches server and classifies
      await saveAiSettings({
        ...base,
        topics: base.topics.map((t) => ({ ...t, enabled: t.id === 'politics' })),
      })
      const allowed1 = await classifyBatchInBackground({
        items: [{ id: 'x:short2', text: 'Should classify when scaled down to 1 topic' }],
        platform: 'x',
      })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(allowed1.results['x:short2']).toEqual({ politics: 0.88 })
      expect(allowed1.quotaExhausted).toBe(true)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('backs off exponentially on AI_UPSTREAM_451, suppresses repeated single-item 451 keys, and resets on manual recovery', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-06T00:00:00.000Z'))
    await setToken('tok_451_backoff')
    const base = createDefaultAiSettings()
    await saveAiSettings({
      ...base,
      topics: base.topics.map((t) => (t.id === 'crypto' ? { ...t, enabled: true } : t)),
    })

    let mode: '451' | 'ok' = '451'
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (mode === '451') {
        return new Response(
          JSON.stringify({
            error: {
              message: 'AI classification provider unavailable for this request or region',
              code: 'AI_UPSTREAM_451',
            },
          }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            scores: [{ crypto: 0.12 }],
            usage: { used: 1, limit: 1000, remaining: 999, resetAt: '2099-01-01T00:00:00.000Z' },
            quotaExhausted: false,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    try {
      // 1st 451 -> hits network once and sets 60s cooldown
      const first = await classifyBatchInBackground({
        items: [{ id: 'x:p1', text: 'Refused single tweet alpha' }],
        platform: 'x',
      })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(first.errorCode).toBe('AI_UPSTREAM_451')
      expect(first.retryAfterMs).toBe(AI_UPSTREAM_451_BACKOFF_MS[0])

      // Subsequent batch within 60s cooldown -> short-circuits locally with 0 network calls
      vi.advanceTimersByTime(10_000)
      const cooled = await classifyBatchInBackground({
        items: [{ id: 'x:p2', text: 'Another tweet during 451 cooldown' }],
        platform: 'x',
      })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(cooled.errorCode).toBe('AI_UPSTREAM_451')
      expect(cooled.retryAfterMs).toBe(AI_UPSTREAM_451_BACKOFF_MS[0] - 10_000)

      // After 60s cooldown expires: the previously 451-refused single tweet is still suppressed for 30m
      vi.advanceTimersByTime(55_000)
      const suppressedSame = await classifyBatchInBackground({
        items: [{ id: 'x:p1_remount', text: 'Refused single tweet alpha' }],
        platform: 'x',
      })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(suppressedSame.results).toEqual({})

      // A different tweet probes once after 60s -> gets 2nd 451 and escalates cooldown to 5m (300_000ms)
      const second = await classifyBatchInBackground({
        items: [{ id: 'x:p3', text: 'Second tweet probing after 1m cooldown' }],
        platform: 'x',
      })
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(second.retryAfterMs).toBe(AI_UPSTREAM_451_BACKOFF_MS[1])

      // Manual Options UI test bypasses cooldown, succeeds once upstream recovers, and resets backoff
      mode = 'ok'
      const cryptoTopic = base.topics.find((t) => t.id === 'crypto')!
      const manual = await testSingleTweetWithAi('Manual probe tweet after VPN switch', cryptoTopic, {
        ...base,
        topics: base.topics.map((t) => (t.id === 'crypto' ? { ...t, enabled: true } : t)),
      })
      expect(fetchSpy).toHaveBeenCalledTimes(3)
      expect(manual.score).toBe(0.12)

      // Next background batch proceeds immediately without cooldown
      const resumed = await classifyBatchInBackground({
        items: [{ id: 'x:p4', text: 'Normal tweet after backoff reset' }],
        platform: 'x',
      })
      expect(fetchSpy).toHaveBeenCalledTimes(4)
      expect(resumed.results['x:p4']).toEqual({ crypto: 0.12 })
    } finally {
      resetAiUpstreamBackoff()
      fetchSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('isolates L1 and L2 score caches across different BYOK models and endpoints', async () => {
    const base = createDefaultAiSettings()
    const enabledTopics = base.topics.map((t) => (t.id === 'politics' ? { ...t, enabled: true } : t))
    const politicsTopic = enabledTopics.find((t) => t.id === 'politics')!

    const requests: Array<{ url: string; model: string }> = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any) => {
      const url = String(input)
      const body = JSON.parse(init.body)
      requests.push({ url, model: body.model })
      const score = body.model === 'jev-1.16' ? (url.includes('/go/') ? 0.91 : 0.62) : 0.23
      return new Response(
        JSON.stringify({
          answers: { p0__politics: { type: 'noul', noul: score } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    try {
      const sampleText = 'Senate committee debate on infrastructure bill'

      // 1. OpenCode Go + jev-1.16 -> 0.91
      const go16Settings = {
        ...base,
        useByok: true,
        byokApiKey: 'oc_key',
        byokEndpoint: 'https://opencode.ai/inference/go/systemone/v1/systemone',
        byokModel: 'jev-1.16',
        topics: enabledTopics,
      }
      await saveAiSettings(go16Settings)
      const r1 = await classifyBatchInBackground({ items: [{ id: 'x:1', text: sampleText }], platform: 'x' })
      expect(r1.results['x:1']).toEqual({ politics: 0.91 })
      expect(requests).toHaveLength(1)
      expect(requests[0]).toEqual({
        url: 'https://opencode.ai/inference/go/systemone/v1/systemone',
        model: 'jev-1.16',
      })

      // 2. Switch model to jev-1.14 on same endpoint -> cache miss, calls jev-1.14 -> 0.23
      const go14Settings = { ...go16Settings, byokModel: 'jev-1.14' }
      await saveAiSettings(go14Settings)
      const r2 = await classifyBatchInBackground({ items: [{ id: 'x:1', text: sampleText }], platform: 'x' })
      expect(r2.results['x:1']).toEqual({ politics: 0.23 })
      expect(requests).toHaveLength(2)
      expect(requests[1]?.model).toBe('jev-1.14')

      // 3. Switch endpoint to OpenCode Console with jev-1.16 -> cache miss, calls Console endpoint -> 0.62
      const console16Settings = {
        ...go16Settings,
        byokEndpoint: 'https://opencode.ai/inference/systemone/v1/systemone',
      }
      await saveAiSettings(console16Settings)
      const r3 = await testSingleTweetWithAi(sampleText, politicsTopic, console16Settings)
      expect(r3.score).toBe(0.62)
      expect(requests).toHaveLength(3)
      expect(requests[2]?.url).toBe('https://opencode.ai/inference/systemone/v1/systemone')

      // 4. Switch back to OpenCode Go + jev-1.16 -> hits isolated cache (0 extra fetch calls)
      await saveAiSettings(go16Settings)
      const r4 = await testSingleTweetWithAi(sampleText, politicsTopic, go16Settings)
      expect(r4.score).toBe(0.91)
      expect(requests).toHaveLength(3)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('does not cache scores when custom BYOK endpoint returns malformed HTTP 200 JSON or missing answers', async () => {
    const base = createDefaultAiSettings()
    const enabledTopics = base.topics.map((t) => (t.id === 'politics' ? { ...t, enabled: true } : t))
    await saveAiSettings({
      ...base,
      useByok: true,
      byokApiKey: 'oc_key',
      byokEndpoint: 'https://proxy.example.com/v1/systemone',
      byokModel: 'jev-1.16',
      topics: enabledTopics,
    })

    let call = 0
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      call++
      if (call === 1) {
        return new Response('<html>502 gateway proxy</html>', { status: 200 })
      }
      if (call === 2) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ answers: { p0__politics: { type: 'noul', noul: 0.94 } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    try {
      const sampleText = 'Election recount ballot audit statement'

      // 1st attempt: 200 HTML -> AI_INVALID_RESPONSE, no cached 0 score
      const res1 = await classifyBatchInBackground({ items: [{ id: 'x:1', text: sampleText }], platform: 'x' })
      expect(res1.errorCode).toBe('AI_INVALID_RESPONSE')
      expect(res1.results).toEqual({})

      // 2nd attempt: 200 JSON missing `answers` -> still calls upstream (not cached), returns AI_INVALID_RESPONSE
      const res2 = await classifyBatchInBackground({ items: [{ id: 'x:1', text: sampleText }], platform: 'x' })
      expect(res2.errorCode).toBe('AI_INVALID_RESPONSE')
      expect(res2.results).toEqual({})

      // 3rd attempt: valid response -> succeeds with 0.94
      const res3 = await classifyBatchInBackground({ items: [{ id: 'x:1', text: sampleText }], platform: 'x' })
      expect(res3.error).toBeUndefined()
      expect(res3.results['x:1']).toEqual({ politics: 0.94 })
      expect(fetchSpy).toHaveBeenCalledTimes(3)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
