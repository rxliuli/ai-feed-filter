import type { BrowserContext, Route } from 'playwright'

export const PROD_API_ORIGIN = 'https://twitter-filter.rxliuli.com'

export interface CapturedRequest {
  method: string
  path: string
  authorization: string | null
  body: unknown
}

export interface MockFilterServerState {
  tier: 'free' | 'pro'
  billingConfigured: boolean
  askAiUsed: number
  askAiLimit: number
  askAiMode: 'ok' | 'not_configured' | 'upstream_error'
  classifyMode: 'ok' | 'upstream_451'
  askAiResponse?: {
    reply: string
    cards: Array<Record<string, unknown>>
    retries?: number
  }
  /** Optional dynamic handler for multi-step Ask AI tool-calling E2E tests */
  askAiHandler?: (body: Record<string, unknown>, state: MockFilterServerState) => Record<string, unknown> | null
  classifyScoreBySubstring: Record<string, Record<string, number>>
  requests: CapturedRequest[]
}

const DEFAULT_RESET_AT = '2099-01-01T00:00:00.000Z'

export async function installMockFilterServer(
  context: BrowserContext,
  initial?: Partial<MockFilterServerState>,
): Promise<MockFilterServerState> {
  const state: MockFilterServerState = {
    tier: 'pro',
    billingConfigured: true,
    askAiUsed: 0,
    askAiLimit: 50,
    askAiMode: 'ok',
    classifyMode: 'ok',
    classifyScoreBySubstring: {},
    requests: [],
    ...initial,
  }

  const jsonHeaders = {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  }

  const fulfillJson = (route: Route, status: number, body: unknown) =>
    route.fulfill({
      status,
      headers: jsonHeaders,
      body: JSON.stringify(body),
    })

  // Silence external telemetry pings from @extport/wxt in deterministic offline E2E runs
  await context.route('https://api.extport.dev/**', (route) =>
    route.fulfill({ status: 204, headers: jsonHeaders, body: '' }),
  )

  await context.route(`${PROD_API_ORIGIN}/api/**`, async (route) => {
    const req = route.request()
    const method = req.method()
    if (method === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: jsonHeaders, body: '' })
    }

    const url = new URL(req.url())
    const path = url.pathname
    const authorization = req.headers()['authorization'] ?? null
    let body: unknown = undefined
    if (req.postData()) {
      try {
        body = JSON.parse(req.postData()!)
      } catch {
        body = req.postData()
      }
    }

    state.requests.push({ method, path, authorization, body })

    if (path === '/api/health') {
      return fulfillJson(route, 200, { status: 'ok' })
    }

    if (path === '/api/rules/recommended') {
      return fulfillJson(route, 200, { success: true, data: [] })
    }

    if (path === '/api/auth/me' && method === 'GET') {
      if (!authorization) {
        return fulfillJson(route, 401, { error: { message: 'Unauthorized', code: 'UNAUTHORIZED' } })
      }
      return fulfillJson(route, 200, {
        success: true,
        data: {
          id: 'usr_e2e_01',
          email: 'e2e-tester@example.com',
          name: 'E2E Tester',
          displayName: 'E2E Tester',
        },
      })
    }

    if (path === '/api/me/rules' && method === 'GET') {
      return fulfillJson(route, 200, { success: true, data: [] })
    }

    if (path === '/api/billing/subscription' && method === 'GET') {
      if (!authorization) {
        return fulfillJson(route, 401, { error: { message: 'Unauthorized', code: 'UNAUTHORIZED' } })
      }
      const isPro = state.tier === 'pro'
      return fulfillJson(route, 200, {
        success: true,
        data: {
          tier: isPro ? 'pro' : 'free',
          active: isPro,
          isPro,
          status: isPro ? 'active' : null,
          subscriptionId: isPro ? 'sub_e2e_pro' : null,
          currentPeriodStart: isPro ? '2026-12-01T00:00:00.000Z' : null,
          currentPeriodEnd: isPro ? '2027-01-01T00:00:00.000Z' : null,
          cancelAtPeriodEnd: false,
          billingConfigured: state.billingConfigured,
          entitlements: isPro
            ? {
                dailyAiLimit: 10_000,
                dailyAiCreditLimit: 20_000,
                dailyAiTokenCap: 5_000_000,
                maxCustomAiTopics: 10,
                maxSubscribedRules: 100,
                askAiEnabled: true,
                dailyAskAiLimit: state.askAiLimit,
              }
            : {
                dailyAiLimit: 1_000,
                dailyAiCreditLimit: 2_000,
                dailyAiTokenCap: 500_000,
                maxCustomAiTopics: 1,
                maxSubscribedRules: 10,
                askAiEnabled: false,
                dailyAskAiLimit: 0,
              },
          askAiUsage: {
            used: state.askAiUsed,
            limit: isPro ? state.askAiLimit : 0,
            remaining: isPro ? Math.max(0, state.askAiLimit - state.askAiUsed) : 0,
            resetAt: DEFAULT_RESET_AT,
          },
        },
      })
    }

    if (path === '/api/ai/usage' && method === 'GET') {
      const isPro = state.tier === 'pro'
      return fulfillJson(route, 200, {
        success: true,
        data: {
          used: 0,
          limit: isPro ? 10_000 : 1_000,
          remaining: isPro ? 10_000 : 1_000,
          resetAt: DEFAULT_RESET_AT,
          credits: {
            used: 0,
            limit: isPro ? 20_000 : 2_000,
            remaining: isPro ? 20_000 : 2_000,
            baseCostPerPost: 1,
            costPerTopic: 1,
          },
        },
      })
    }

    if (path === '/api/ai/ask-rule' && method === 'POST') {
      if (!authorization) {
        return fulfillJson(route, 401, { error: { message: 'Unauthorized', code: 'UNAUTHORIZED' } })
      }
      if (state.tier !== 'pro') {
        return fulfillJson(route, 403, {
          error: { message: 'Ask AI is available on the Pro plan', code: 'PRO_REQUIRED' },
        })
      }
      if (state.askAiMode === 'not_configured') {
        return fulfillJson(route, 503, {
          error: { message: 'Ask AI is not configured on the server', code: 'ASK_AI_NOT_CONFIGURED' },
        })
      }
      if (state.askAiMode === 'upstream_error') {
        return fulfillJson(route, 502, {
          error: { message: 'Ask AI provider returned an error', code: 'ASK_AI_UPSTREAM_ERROR' },
        })
      }

      const reqPayload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
      if (state.askAiHandler) {
        const customData = state.askAiHandler(reqPayload, state)
        if (customData) {
          return fulfillJson(route, 200, { success: true, data: customData })
        }
      }

      if (!reqPayload.continuationToken) {
        state.askAiUsed += 1
      }
      const response = state.askAiResponse ?? {
        reply: 'Here are a Hacker News expression rule and a custom AI topic tailored to your request.',
        cards: [
          {
            kind: 'rule',
            platform: 'hackernews',
            name: 'Collapse Low-Score HN Posts',
            description: 'Collapse Hacker News posts with fewer than 20 points.',
            action: 'mark',
            condition: 'post.score < 20',
          },
          {
            kind: 'custom_ai_topic',
            name: 'AI Hype & Announcements',
            description: 'Filter posts primarily about AI model announcements and hype.',
            prompt: 'Is {post} primarily about AI model releases, LLM hype, or AI industry news?',
            criteria: {
              true: 'Posts focused on AI models, LLMs, AGI, or AI startups.',
              false: 'General software engineering, systems, or non-AI topics.',
            },
          },
        ],
        retries: 0,
      }

      const firstRule = response.cards.find((c) => c.kind === 'rule')
      return fulfillJson(route, 200, {
        success: true,
        data: {
          reply: response.reply,
          cards: response.cards,
          ...(firstRule
            ? {
                draft: {
                  name: firstRule.name,
                  description: firstRule.description,
                  platform: firstRule.platform,
                  action: firstRule.action,
                  condition: firstRule.condition,
                },
              }
            : {}),
          retries: response.retries ?? 0,
          usage: {
            used: state.askAiUsed,
            limit: state.askAiLimit,
            remaining: Math.max(0, state.askAiLimit - state.askAiUsed),
            resetAt: DEFAULT_RESET_AT,
          },
        },
      })
    }

    if (path === '/api/ai/classify' && method === 'POST') {
      if (state.classifyMode === 'upstream_451') {
        return fulfillJson(route, 502, {
          error: {
            message: 'AI classification provider unavailable for this request or region',
            code: 'AI_UPSTREAM_451',
          },
        })
      }
      const payload = (body ?? {}) as { texts?: string[]; topics?: Array<{ id: string }> }
      const texts = Array.isArray(payload.texts) ? payload.texts : []
      const topics = Array.isArray(payload.topics) ? payload.topics : []
      const scores = texts.map((text) => {
        const scoreMap: Record<string, number> = {}
        for (const t of topics) {
          let score = 0.05
          for (const [needle, topicScores] of Object.entries(state.classifyScoreBySubstring)) {
            if (text.toLowerCase().includes(needle.toLowerCase())) {
              score = topicScores[t.id] ?? topicScores['*'] ?? score
            }
          }
          scoreMap[t.id] = score
        }
        return scoreMap
      })
      return fulfillJson(route, 200, {
        success: true,
        data: {
          scores,
          quotaExhausted: false,
          usage: {
            used: texts.length,
            limit: 10_000,
            remaining: Math.max(0, 10_000 - texts.length),
            resetAt: DEFAULT_RESET_AT,
            credits: {
              used: texts.length * Math.max(1, topics.length + 1),
              limit: 20_000,
              remaining: 20_000 - texts.length * Math.max(1, topics.length + 1),
              baseCostPerPost: 1,
              costPerTopic: 1,
            },
          },
        },
      })
    }

    if (path === '/api/ai/feedback' && method === 'POST') {
      return fulfillJson(route, 200, { success: true, data: { recorded: true } })
    }

    return fulfillJson(route, 200, { success: true, data: null })
  })

  return state
}
