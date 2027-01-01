import { describe, it, expect, vi } from 'vitest'
import type { TweetData } from '@/lib/extract/types'
import { buildTweetAiText, evaluateAiScores, shouldSendTweetToAi } from './evaluate'
import {
  BYOK_PROVIDER_PRESETS,
  DEFAULT_BYOK_ENDPOINT,
  DEFAULT_BYOK_MODEL,
  matchByokPreset,
  normalizeByokEndpoint,
  resolveByokModel,
} from './byok'
import {
  BUILTIN_AI_PRESETS,
  CUSTOM_TOPIC_TEMPLATES,
  DEFAULT_CUSTOM_TOPIC_CRITERIA,
  buildWireTopic,
  computeTopicsSignature,
  createDefaultAiSettings,
  mergeWithBuiltinPresets,
} from './presets'
import { ByokTypeSafeProvider, reportAiFeedbackInBackground } from './provider'
import {
  FREE_DAILY_AI_CREDITS,
  PRO_DAILY_AI_CREDITS,
  estimatePostsFromCredits,
  getAiUsagePercent,
  getPostCreditCost,
  isQuotaExhaustedForTopics,
  resolveAiCreditUsage,
} from './quota'

function makeTweet(overrides: Partial<TweetData> = {}): TweetData {
  return {
    element: {} as Element,
    tweetId: '123456',
    text: 'This is a normal tweet with enough text to classify.',
    userId: 'u_other',
    username: 'someone',
    displayName: 'Someone',
    avatarUrl: null,
    isBlueVerified: false,
    isVerified: false,
    isReply: false,
    hasLinks: false,
    hasMedia: false,
    isFollowing: false,
    isProtected: false,
    ...overrides,
  }
}

describe('shouldSendTweetToAi', () => {
  it('accepts normal public tweets from non-followed users', () => {
    expect(shouldSendTweetToAi(makeTweet(), 'u_me')).toBe(true)
  })

  it('skips own tweets, followed users, and protected accounts', () => {
    expect(shouldSendTweetToAi(makeTweet({ userId: 'u_me' }), 'u_me')).toBe(false)
    expect(shouldSendTweetToAi(makeTweet({ isFollowing: true }), 'u_me')).toBe(false)
    expect(shouldSendTweetToAi(makeTweet({ isProtected: true }), 'u_me')).toBe(false)
  })

  it('skips empty or URL-only tweets', () => {
    expect(shouldSendTweetToAi(makeTweet({ text: 'https://t.co/abc123' }), 'u_me')).toBe(false)
    expect(shouldSendTweetToAi(makeTweet({ text: 'ok' }), 'u_me')).toBe(false)
    expect(shouldSendTweetToAi(makeTweet({ text: '今天的晚霞真好看，开心！' }), 'u_me')).toBe(true)
  })
})

describe('buildTweetAiText', () => {
  it('returns plain tweet text when there is no quoted tweet', () => {
    expect(buildTweetAiText(makeTweet({ text: '  Normal post  ' }))).toBe('Normal post')
  })

  it('appends a concise quoted-tweet summary capped at 240 chars', () => {
    const longQuote = 'A'.repeat(300)
    const result = buildTweetAiText(
      makeTweet({
        text: 'This is wild',
        quotedTweet: {
          ...makeTweet({ tweetId: 'q1', username: 'alice', text: `  ${longQuote}  ` }),
        },
      }),
    )
    expect(result).toBe(`This is wild\n[Quoting @alice: ${'A'.repeat(240)}]`)
  })
})

describe('evaluateAiScores', () => {
  const topics = [
    { id: 'politics', name: 'Politics', enabled: true, threshold: 0.75 },
    { id: 'crypto', name: 'Crypto', enabled: true, threshold: 0.75, displayModeOverride: 'hidden' as const },
    { id: 'spoilers', name: 'Spoilers', enabled: false, threshold: 0.5 },
  ]

  it('returns null when no enabled topic meets threshold', () => {
    expect(evaluateAiScores({ politics: 0.4, crypto: 0.74, spoilers: 0.99 }, topics, 'collapsed')).toBeNull()
  })

  it('picks the highest-scoring enabled topic and applies defaultDisplayMode', () => {
    const decision = evaluateAiScores({ politics: 0.82, crypto: 0.95 }, topics, 'collapsed')
    expect(decision).toEqual({
      topicId: 'crypto',
      topicName: 'Crypto',
      score: 0.95,
      displayMode: 'collapsed',
    })
  })

  it('uses hidden when defaultDisplayMode is hidden', () => {
    const decision = evaluateAiScores({ politics: 0.88, crypto: 0.1 }, topics, 'hidden')
    expect(decision?.displayMode).toBe('hidden')
  })
})

describe('presets & signature', () => {
  it('merges saved settings with all built-in presets while preserving custom topics and migrating legacy dimmed mode', () => {
    const merged = mergeWithBuiltinPresets({
      defaultDisplayMode: 'dimmed' as any,
      topics: [
        {
          id: 'politics',
          name: 'Old Name',
          description: 'Old',
          presetId: 'politics',
          prompt: 'old',
          enabled: true,
          threshold: 0.9,
          displayModeOverride: 'dimmed' as any,
          negativeExamples: ['Neutral park budget post'],
          matched: 42,
        },
        {
          id: 'custom_1',
          name: 'GTA 6 Spoilers',
          description: 'GTA 6 leaks',
          prompt: 'GTA 6 leaks',
          enabled: true,
          threshold: 0.75,
          negativeExamples: [],
          matched: 3,
        },
      ],
    })

    expect(merged.defaultDisplayMode).toBe('collapsed')
    expect(merged.topics.length).toBe(BUILTIN_AI_PRESETS.length + 1)

    const politics = merged.topics.find((t) => t.id === 'politics')!
    expect(politics.enabled).toBe(true)
    expect(politics.threshold).toBe(0.9)
    expect(politics.displayModeOverride).toBe('collapsed')
    expect(politics.negativeExamples).toEqual(['Neutral park budget post'])
    expect(politics.matched).toBe(42)

    const custom = merged.topics.find((t) => t.id === 'custom_1')!
    expect(custom.name).toBe('GTA 6 Spoilers')
    expect(custom.presetId).toBeUndefined()
  })

  it('clears stale negativeExamples when a built-in preset promptRevision upgrades while preserving unchanged presets and custom topics', () => {
    const aiSlopPreset = BUILTIN_AI_PRESETS.find((p) => p.id === 'ai_slop')!
    const cryptoPreset = BUILTIN_AI_PRESETS.find((p) => p.id === 'crypto')!
    const politicsPreset = BUILTIN_AI_PRESETS.find((p) => p.id === 'politics')!

    const migrated = mergeWithBuiltinPresets({
      topics: [
        // Legacy saved ai_slop without promptRevision (v1/v2) -> should clear stale negativeExamples
        {
          id: 'ai_slop',
          name: 'AI Slop & Hype',
          description: 'Old',
          presetId: 'ai_slop',
          prompt: 'Old v1 prompt',
          enabled: true,
          threshold: 0.75,
          negativeExamples: ['What a great perspective!'],
          matched: 12,
        },
        // Already at current promptRevision -> should preserve newly added negativeExamples
        {
          id: 'crypto',
          name: 'Crypto, NFT & Web3',
          description: 'Current',
          presetId: 'crypto',
          promptRevision: cryptoPreset.promptRevision,
          prompt: 'Current',
          enabled: true,
          threshold: 0.75,
          negativeExamples: ['Keep my v3 correction'],
          matched: 5,
        },
        // Unchanged preset (promptRevision = 1) -> preserves negativeExamples even without stored promptRevision
        {
          id: 'politics',
          name: 'Politics & Elections',
          description: 'Old',
          presetId: 'politics',
          prompt: politicsPreset.prompt,
          enabled: true,
          threshold: 0.75,
          negativeExamples: ['Local park budget'],
          matched: 3,
        },
        // Custom topic -> always preserves negativeExamples
        {
          id: 'custom_1',
          name: 'Custom',
          description: 'Custom',
          prompt: 'Sports scores',
          enabled: true,
          threshold: 0.75,
          negativeExamples: ['Morning 5k jog'],
          matched: 1,
        },
      ],
    })

    const aiSlop = migrated.topics.find((t) => t.id === 'ai_slop')!
    expect(aiSlop.promptRevision).toBe(aiSlopPreset.promptRevision)
    expect(aiSlop.negativeExamples).toEqual([])
    expect(aiSlop.enabled).toBe(true)
    expect(aiSlop.matched).toBe(12)

    const crypto = migrated.topics.find((t) => t.id === 'crypto')!
    expect(crypto.negativeExamples).toEqual(['Keep my v3 correction'])

    const politics = migrated.topics.find((t) => t.id === 'politics')!
    expect(politics.promptRevision).toBe(1)
    expect(politics.negativeExamples).toEqual(['Local park budget'])

    const custom = migrated.topics.find((t) => t.id === 'custom_1')!
    expect(custom.negativeExamples).toEqual(['Morning 5k jog'])
  })

  it('starts with all built-in presets disabled by default and changes signature when negativeExamples change', () => {
    const base = createDefaultAiSettings()
    expect(base.topics.every((t) => t.enabled === false)).toBe(true)

    const enabled = {
      ...base,
      topics: base.topics.map((t) => (t.id === 'politics' ? { ...t, enabled: true } : t)),
    }
    const sig1 = computeTopicsSignature(enabled.topics)
    const updated = {
      ...enabled,
      topics: enabled.topics.map((t) =>
        t.id === 'politics' ? { ...t, negativeExamples: ['A friendly civic reminder'] } : t,
      ),
    }
    const sig2 = computeTopicsSignature(updated.topics)
    expect(sig1).not.toBe(sig2)
  })

  it('groups built-in presets into Feed Noise (5) and Topics to Mute (3) and provides valid quick templates', () => {
    const noise = BUILTIN_AI_PRESETS.filter((p) => p.category === 'noise')
    const topics = BUILTIN_AI_PRESETS.filter((p) => p.category === 'topic')
    expect(noise).toHaveLength(5)
    expect(topics).toHaveLength(3)
    expect(CUSTOM_TOPIC_TEMPLATES.length).toBeGreaterThanOrEqual(6)
    for (const tpl of CUSTOM_TOPIC_TEMPLATES) {
      expect(tpl.name.length).toBeLessThanOrEqual(48)
      expect(tpl.prompt.length).toBeLessThanOrEqual(300)
    }
  })

  it('wraps plain-language custom topics with filter-intent phrasing and default criteria while preserving {post} prompts', () => {
    const plainWire = buildWireTopic({
      id: 'custom_fintech',
      name: 'Fintech Only',
      description: 'Keep: fintech. Hide: ads, memes.',
      prompt: 'Keep: fintech. Hide: ads, memes.',
      enabled: true,
      threshold: 0.75,
      negativeExamples: ['JPMorgan S&P outlook'],
      matched: 0,
    })
    expect(plainWire.instructions).toBe('Should {post} be hidden by this filter: Keep: fintech. Hide: ads, memes.?')
    expect(plainWire.criteria?.true).toBe(DEFAULT_CUSTOM_TOPIC_CRITERIA.true)
    expect(plainWire.criteria?.false).toContain(DEFAULT_CUSTOM_TOPIC_CRITERIA.false)
    expect(plainWire.criteria?.false).toContain('(1) "JPMorgan S&P outlook"')

    const explicitWire = buildWireTopic({
      id: 'custom_explicit',
      name: 'Explicit',
      description: 'Is {post} a giveaway?',
      prompt: 'Is {post} a giveaway?',
      enabled: true,
      threshold: 0.75,
      negativeExamples: [],
      matched: 0,
    })
    expect(explicitWire.instructions).toBe('Is {post} a giveaway?')
    expect(explicitWire.criteria).toBeUndefined()
  })
})

describe('ByokTypeSafeProvider', () => {
  it('batches texts and wire topics into a single TypeSafe System One request with criteria.false for corrections', async () => {
    let capturedBody: any = null
    const mockFetch = vi.fn(async (_url: any, init: any) => {
      capturedBody = JSON.parse(init.body)
      return new Response(
        JSON.stringify({
          model: 'jev-1.14.0',
          answers: {
            p0__politics: { type: 'noul', noul: 0.91 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const provider = new ByokTypeSafeProvider('apikey_test', mockFetch as unknown as typeof fetch)
    const wire = buildWireTopic({
      id: 'politics',
      name: 'Politics',
      description: 'Politics',
      presetId: 'politics',
      prompt: 'Is {post} about politics and elections?',
      criteria: {
        true: 'Names politicians or elections',
        false: 'No political subject matter',
      },
      enabled: true,
      threshold: 0.75,
      negativeExamples: ['Local library hours'],
      matched: 0,
    })

    const res = await provider.classify(['Election polling update'], [wire])

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(capturedBody.model).toBe('jev-latest')
    expect(capturedBody.questions['p0__politics'].instructions).toBe('Is post p0 about politics and elections?')
    expect(capturedBody.questions['p0__politics'].criteria.false).toContain('No political subject matter')
    expect(capturedBody.questions['p0__politics'].criteria.false).toContain('Local library hours')
    expect(res.scores).toEqual([{ politics: 0.91 }])
  })

  it('normalizes full endpoints, base URLs, and localhost proxies while rejecting insecure or malformed URLs', () => {
    expect(normalizeByokEndpoint()).toEqual({
      ok: true,
      url: DEFAULT_BYOK_ENDPOINT,
      host: 'api.typesafe.ai',
      isDefault: true,
    })
    expect(normalizeByokEndpoint('   ')).toEqual({
      ok: true,
      url: DEFAULT_BYOK_ENDPOINT,
      host: 'api.typesafe.ai',
      isDefault: true,
    })
    expect(normalizeByokEndpoint('https://api.typesafe.ai/v1')).toEqual({
      ok: true,
      url: DEFAULT_BYOK_ENDPOINT,
      host: 'api.typesafe.ai',
      isDefault: true,
    })
    expect(normalizeByokEndpoint('https://opencode.ai/inference/go/systemone/v1/systemone')).toEqual({
      ok: true,
      url: 'https://opencode.ai/inference/go/systemone/v1/systemone',
      host: 'opencode.ai',
      isDefault: false,
    })
    expect(normalizeByokEndpoint('https://opencode.ai/inference/go/systemone/v1/systemone/')).toEqual({
      ok: true,
      url: 'https://opencode.ai/inference/go/systemone/v1/systemone',
      host: 'opencode.ai',
      isDefault: false,
    })
    expect(normalizeByokEndpoint('https://opencode.ai/inference/go/systemone/v1')).toEqual({
      ok: true,
      url: 'https://opencode.ai/inference/go/systemone/v1/systemone',
      host: 'opencode.ai',
      isDefault: false,
    })
    expect(normalizeByokEndpoint('https://opencode.ai/inference/systemone/v1/')).toEqual({
      ok: true,
      url: 'https://opencode.ai/inference/systemone/v1/systemone',
      host: 'opencode.ai',
      isDefault: false,
    })
    expect(normalizeByokEndpoint('http://localhost:8787/v1')).toEqual({
      ok: true,
      url: 'http://localhost:8787/v1/systemone',
      host: 'localhost:8787',
      isDefault: false,
    })
    expect(normalizeByokEndpoint('http://127.0.0.1:8080/v1/systemone')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8080/v1/systemone',
      host: '127.0.0.1:8080',
      isDefault: false,
    })

    // Reject non-localhost http, invalid schemes, malformed strings, and embedded credentials
    expect(normalizeByokEndpoint('http://opencode.ai/inference/go/systemone/v1').ok).toBe(false)
    expect(normalizeByokEndpoint('javascript:alert(1)').ok).toBe(false)
    expect(normalizeByokEndpoint('file:///etc/passwd').ok).toBe(false)
    expect(normalizeByokEndpoint('opencode.ai/inference/go/systemone/v1').ok).toBe(false)
    expect(normalizeByokEndpoint('https://user:pass@opencode.ai/inference/go/systemone/v1').ok).toBe(false)

    // Preset matching recognizes both full URLs and base URLs
    expect(matchByokPreset('')?.id).toBe('typesafe')
    expect(matchByokPreset('https://api.typesafe.ai/v1')?.id).toBe('typesafe')
    expect(matchByokPreset('https://opencode.ai/inference/go/systemone/v1')?.id).toBe('opencode-go')
    expect(matchByokPreset('https://opencode.ai/inference/systemone/v1/systemone')?.id).toBe('opencode-console')
    expect(matchByokPreset('https://proxy.example.com/v1')).toBeNull()
    expect(BYOK_PROVIDER_PRESETS.map((p) => p.id)).toEqual(['typesafe', 'opencode-go', 'opencode-console'])
    expect(resolveByokModel('  jev-1.16  ')).toBe('jev-1.16')
    expect(resolveByokModel('')).toBe(DEFAULT_BYOK_MODEL)
  })

  it('sends requests to custom OpenCode endpoint + model and formats host-specific errors', async () => {
    let capturedUrl = ''
    let capturedBody: any = null
    let capturedAuth = ''
    const mockFetch = vi.fn(async (url: any, init: any) => {
      capturedUrl = String(url)
      capturedAuth = init.headers.Authorization
      capturedBody = JSON.parse(init.body)
      return new Response(
        JSON.stringify({
          answers: { p0__crypto: { type: 'noul', noul: 0.88 } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    // Base URL without /systemone is normalized automatically
    const provider = new ByokTypeSafeProvider('oc_secret_key', {
      endpoint: 'https://opencode.ai/inference/go/systemone/v1',
      model: 'jev-1.16',
      fetchFn: mockFetch as unknown as typeof fetch,
    })

    const wire = buildWireTopic(createDefaultAiSettings().topics.find((t) => t.id === 'crypto')!)
    const res = await provider.classify(['Buy this new memecoin'], [wire])

    expect(capturedUrl).toBe('https://opencode.ai/inference/go/systemone/v1/systemone')
    expect(capturedAuth).toBe('Bearer oc_secret_key')
    expect(capturedBody.model).toBe('jev-1.16')
    expect(res.scores).toEqual([{ crypto: 0.88 }])

    // 401 on custom endpoint reports actual host instead of blaming TypeSafe AI
    const unauthorizedProvider = new ByokTypeSafeProvider('bad_key', {
      endpoint: 'https://opencode.ai/inference/go/systemone/v1/systemone',
      model: 'jev-1.16',
      fetchFn: vi.fn(async () => new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch,
    })
    const authErr = await unauthorizedProvider.classify(['Hello'], [wire])
    expect(authErr.error).toBe('Invalid API key for opencode.ai')
    expect(authErr.error).not.toContain('TypeSafe')

    // 401 on default endpoint keeps TypeSafe wording
    const defaultAuthProvider = new ByokTypeSafeProvider('bad_default_key', {
      fetchFn: vi.fn(async () => new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch,
    })
    const defaultAuthErr = await defaultAuthProvider.classify(['Hello'], [wire])
    expect(defaultAuthErr.error).toBe('Invalid TypeSafe API key')

    // 403 preserves upstream JSON error.message and returns AI_UPSTREAM_403
    const forbiddenJsonProvider = new ByokTypeSafeProvider('oc_key', {
      endpoint: 'https://opencode.ai/inference/go/systemone/v1/systemone',
      model: 'jev-1.16',
      fetchFn: vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: 'OpenCode Go subscription required.' } }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          }),
      ) as unknown as typeof fetch,
    })
    const forbiddenJsonErr = await forbiddenJsonProvider.classify(['Hello'], [wire])
    expect(forbiddenJsonErr.errorCode).toBe('AI_UPSTREAM_403')
    expect(forbiddenJsonErr.error).toBe('Access denied by opencode.ai (403): OpenCode Go subscription required.')

    // 403 with plain-text body preserves snippet and differentiates from 401
    const forbiddenTextProvider = new ByokTypeSafeProvider('ts_key', {
      fetchFn: vi.fn(async () => new Response('Region blocked by policy', { status: 403 })) as unknown as typeof fetch,
    })
    const forbiddenTextErr = await forbiddenTextProvider.classify(['Hello'], [wire])
    expect(forbiddenTextErr.errorCode).toBe('AI_UPSTREAM_403')
    expect(forbiddenTextErr.error).toBe('TypeSafe API access denied (403): Region blocked by policy')

    // HTTP 200 with non-JSON body (e.g. HTML proxy page) returns AI_INVALID_RESPONSE without throwing
    const html200Provider = new ByokTypeSafeProvider('oc_key', {
      endpoint: 'https://proxy.example.com/v1/systemone',
      model: 'jev-1.16',
      fetchFn: vi.fn(
        async () => new Response('<html><body>Login required</body></html>', { status: 200 }),
      ) as unknown as typeof fetch,
    })
    const html200Err = await html200Provider.classify(['Hello'], [wire])
    expect(html200Err.scores).toEqual([])
    expect(html200Err.errorCode).toBe('AI_INVALID_RESPONSE')
    expect(html200Err.error).toContain('proxy.example.com')

    // HTTP 200 JSON missing `answers` (or non-object answers) returns AI_INVALID_RESPONSE instead of silent 0 scores
    const missingAnswersProvider = new ByokTypeSafeProvider('oc_key', {
      endpoint: 'https://proxy.example.com/v1/systemone',
      model: 'jev-1.16',
      fetchFn: vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ) as unknown as typeof fetch,
    })
    const missingAnswersErr = await missingAnswersProvider.classify(['Hello'], [wire])
    expect(missingAnswersErr.scores).toEqual([])
    expect(missingAnswersErr.errorCode).toBe('AI_INVALID_RESPONSE')
    expect(missingAnswersErr.error).toContain('missing answers')

    const nullAnswersProvider = new ByokTypeSafeProvider('oc_key', {
      endpoint: 'https://proxy.example.com/v1/systemone',
      model: 'jev-1.16',
      fetchFn: vi.fn(
        async () =>
          new Response(JSON.stringify({ answers: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ) as unknown as typeof fetch,
    })
    const nullAnswersErr = await nullAnswersProvider.classify(['Hello'], [wire])
    expect(nullAnswersErr.scores).toEqual([])
    expect(nullAnswersErr.errorCode).toBe('AI_INVALID_RESPONSE')

    // Non-OK error on custom endpoint reports actual host
    const badReqProvider = new ByokTypeSafeProvider('oc_key', {
      endpoint: 'https://opencode.ai/inference/go/systemone/v1/systemone',
      model: 'jev-latest',
      fetchFn: vi.fn(async () => new Response('Unknown model: jev-latest', { status: 400 })) as unknown as typeof fetch,
    })
    const badReqErr = await badReqProvider.classify(['Hello'], [wire])
    expect(badReqErr.error).toContain('API error from opencode.ai (400)')
    expect(badReqErr.error).toContain('Unknown model: jev-latest')
    expect(badReqErr.errorCode).toBe('AI_UPSTREAM_400')

    // Invalid endpoint short-circuits before calling fetch
    const neverCalledFetch = vi.fn()
    const invalidProvider = new ByokTypeSafeProvider('oc_key', {
      endpoint: 'http://example.com/v1/systemone',
      model: 'jev-1.16',
      fetchFn: neverCalledFetch as unknown as typeof fetch,
    })
    const invalidRes = await invalidProvider.classify(['Hello'], [wire])
    expect(neverCalledFetch).not.toHaveBeenCalled()
    expect(invalidRes.errorCode).toBe('AI_INVALID_ENDPOINT')
    expect(invalidRes.error).toContain('https://')

    // Network failure returns AI_NETWORK_ERROR with host context
    const offlineProvider = new ByokTypeSafeProvider('local_key', {
      endpoint: 'http://127.0.0.1:8787/v1',
      model: 'jev-1.16',
      fetchFn: vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }) as unknown as typeof fetch,
    })
    const offlineRes = await offlineProvider.classify(['Hello'], [wire])
    expect(offlineRes.errorCode).toBe('AI_NETWORK_ERROR')
    expect(offlineRes.error).toContain('127.0.0.1:8787')
  })

  it('preserves custom byokEndpoint and byokModel on merge while remaining backward-compatible with legacy settings', () => {
    const legacy = mergeWithBuiltinPresets({
      useByok: true,
      byokApiKey: 'apikey_legacy',
      topics: [],
    })
    expect(legacy.byokApiKey).toBe('apikey_legacy')
    expect(legacy.byokEndpoint).toBeUndefined()
    expect(legacy.byokModel).toBeUndefined()

    const custom = mergeWithBuiltinPresets({
      useByok: true,
      byokApiKey: 'oc_key',
      byokEndpoint: '  https://opencode.ai/inference/go/systemone/v1/systemone  ',
      byokModel: '  jev-1.16  ',
      topics: [],
    })
    expect(custom.byokEndpoint).toBe('https://opencode.ai/inference/go/systemone/v1/systemone')
    expect(custom.byokModel).toBe('jev-1.16')
  })

  it('sends anonymized Wrong feedback only for authenticated shared-server users and strictly skips BYOK', async () => {
    const baseSettings = createDefaultAiSettings()
    const sendFeedbackFn = vi.fn(async () => ({ recorded: true }))

    // 1. Authenticated shared-server user -> sends exact aiText + pre-click pure preset topic + metadata
    const sent = await reportAiFeedbackInBackground(
      {
        topicId: 'crypto',
        tweetText: 'We hit our Codex token limit today',
        aiText: '[r/programming] We hit our Codex token limit today',
        platform: 'reddit',
        score: 0.84,
        threshold: 0.75,
        wasExpanded: true,
      },
      {
        preClickSettings: baseSettings,
        getTokenFn: async () => 'jwt_test_token',
        sendFeedbackFn,
        extensionVersion: '0.0.86',
      },
    )
    expect(sent).toBe(true)
    expect(sendFeedbackFn).toHaveBeenCalledTimes(1)
    expect(sendFeedbackFn).toHaveBeenCalledWith({
      platform: 'reddit',
      topic: buildWireTopic(baseSettings.topics.find((t) => t.id === 'crypto')!),
      text: '[r/programming] We hit our Codex token limit today',
      score: 0.84,
      threshold: 0.75,
      wasExpanded: true,
      extensionVersion: '0.0.86',
    })

    // 2. BYOK user -> strictly skipped (zero network calls)
    sendFeedbackFn.mockClear()
    const byokSent = await reportAiFeedbackInBackground(
      {
        topicId: 'crypto',
        tweetText: 'Private BYOK post',
        platform: 'x',
        score: 0.9,
      },
      {
        preClickSettings: { ...baseSettings, useByok: true, byokApiKey: 'ts_user_key' },
        getTokenFn: async () => 'jwt_test_token',
        sendFeedbackFn,
        extensionVersion: '0.0.86',
      },
    )
    expect(byokSent).toBe(false)
    expect(sendFeedbackFn).not.toHaveBeenCalled()

    // 3. Unauthenticated user -> skipped
    const unauthSent = await reportAiFeedbackInBackground(
      {
        topicId: 'crypto',
        tweetText: 'Logged-out post',
        platform: 'x',
        score: 0.9,
      },
      {
        preClickSettings: baseSettings,
        getTokenFn: async () => null,
        sendFeedbackFn,
        extensionVersion: '0.0.86',
      },
    )
    expect(unauthSent).toBe(false)
    expect(sendFeedbackFn).not.toHaveBeenCalled()
  })
})

describe('weighted AI credit quota helpers', () => {
  it('computes 2 + activeTopics cost and estimates remaining posts across 1..8 topics', () => {
    expect(getPostCreditCost(0)).toBe(3)
    expect(getPostCreditCost(1)).toBe(3)
    expect(getPostCreditCost(3)).toBe(5)
    expect(getPostCreditCost(8)).toBe(10)

    expect(estimatePostsFromCredits(FREE_DAILY_AI_CREDITS, 1)).toBe(1000)
    expect(estimatePostsFromCredits(FREE_DAILY_AI_CREDITS, 3)).toBe(600)
    expect(estimatePostsFromCredits(FREE_DAILY_AI_CREDITS, 8)).toBe(300)
    expect(estimatePostsFromCredits(PRO_DAILY_AI_CREDITS, 1)).toBe(10000)
    expect(estimatePostsFromCredits(PRO_DAILY_AI_CREDITS, 8)).toBe(3000)
  })

  it('supports both authoritative credits payload and legacy post-only cached usage', () => {
    const newUsage = {
      used: 500,
      limit: 1000,
      remaining: 500,
      resetAt: '2099-01-01T00:00:00.000Z',
      credits: {
        used: 1500,
        limit: 3000,
        remaining: 1500,
        baseCostPerPost: 2,
        costPerTopic: 1,
      },
    }
    expect(getAiUsagePercent(newUsage)).toBe(50)
    expect(estimatePostsFromCredits(resolveAiCreditUsage(newUsage).remaining, 1)).toBe(500)
    expect(estimatePostsFromCredits(resolveAiCreditUsage(newUsage).remaining, 8)).toBe(150)

    // Legacy cached payload without `credits`
    const legacyUsage = {
      used: 250,
      limit: 1000,
      remaining: 750,
      resetAt: '2099-01-01T00:00:00.000Z',
    }
    expect(resolveAiCreditUsage(legacyUsage)).toEqual({
      used: 750,
      limit: 3000,
      remaining: 2250,
      baseCostPerPost: 2,
      costPerTopic: 1,
    })
    expect(getAiUsagePercent(legacyUsage)).toBe(25)
  })

  it('evaluates exhaustion per topic count so leftover credits still work when fewer topics are active', () => {
    const leftoverUsage = {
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
    }
    // 5 credits cannot cover 8 topics (cost 10) or 4 topics (cost 6), but CAN cover 1-3 topics (cost 3-5)
    expect(getAiUsagePercent(leftoverUsage)).toBe(99)
    expect(isQuotaExhaustedForTopics(leftoverUsage, 8)).toBe(true)
    expect(isQuotaExhaustedForTopics(leftoverUsage, 4)).toBe(true)
    expect(isQuotaExhaustedForTopics(leftoverUsage, 3)).toBe(false)
    expect(isQuotaExhaustedForTopics(leftoverUsage, 1)).toBe(false)

    // Once fewer than 3 credits remain (cannot cover even 1 topic), percentage hits 100%
    expect(
      getAiUsagePercent({
        ...leftoverUsage,
        remaining: 0,
        credits: { ...leftoverUsage.credits, used: 2998, remaining: 2 },
      }),
    ).toBe(100)
  })
})
