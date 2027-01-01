import { getToken, setToken } from '@/lib/auth/token'
import type { AiClassifyPlatform } from '@/lib/ai/types'
import type { PlatformId } from '@/lib/sites/types'

// Port pinned in filter-server's wrangler.jsonc (dev.port) — kept off Wrangler's shared
// default 8787 so an unrelated Workers project on this machine can't silently steal it.
const BASE_URL = import.meta.env.DEV ? 'http://localhost:18787' : 'https://twitter-filter.rxliuli.com'

/**
 * Max number of screen names per rule. Primary user-facing limit —
 * keep in sync with filter-server's MAX_SCREEN_NAMES_COUNT.
 */
export const MAX_SCREEN_NAMES_COUNT = 100_000
/** Keep in sync with filter-server's MAX_PUBLISHED_RULES_PER_USER. */
export const MAX_PUBLISHED_RULES = 10
/** Keep in sync with filter-server's MAX_SUBSCRIBED_RULES_PER_USER. */
export const MAX_SUBSCRIBED_RULES = 10

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getToken()
  if (!token) return {}
  return { Authorization: `Bearer ${token}` }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, init)
  if (res.status === 304) throw new NotModifiedError()
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    const err = (body as any)?.error
    throw new ApiError(res.status, err?.message || res.statusText, err?.code, err?.details)
  }

  // Auto-rotate token if server signals renewal. Must be awaited so a
  // subsequent request can't read the old token from storage in between.
  const newToken = res.headers.get('X-New-Token')
  if (newToken) {
    await setToken(newToken)
  }

  const json = await res.json()
  return (json as any).data ?? json
}

/** Like `request` but returns the raw response body as a string (for text endpoints). */
async function requestText(path: string, init?: RequestInit): Promise<string> {
  const res = await fetch(`${BASE_URL}${path}`, init)
  if (res.status === 304) throw new NotModifiedError()
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    const err = (body as any)?.error
    throw new ApiError(res.status, err?.message || res.statusText, err?.code, err?.details)
  }
  const newToken = res.headers.get('X-New-Token')
  if (newToken) {
    await setToken(newToken)
  }
  return res.text()
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public details?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export class NotModifiedError extends Error {
  constructor() {
    super('Not Modified')
    this.name = 'NotModifiedError'
  }
}

// Auth

export async function sendCode(email: string) {
  return request('/api/auth/send-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  })
}

export interface AuthUser {
  id: string
  email: string
  name: string
  displayName: string | null
}

export async function verifyCode(email: string, code: string) {
  return request<{ user: AuthUser; token: string }>('/api/auth/verify-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code }),
  })
}

export async function getMe() {
  return request<AuthUser>('/api/auth/me', {
    headers: await authHeaders(),
  })
}

export async function updateDisplayName(displayName: string) {
  return request<AuthUser>('/api/auth/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ displayName }),
  })
}

export async function logout() {
  return request('/api/auth/session', {
    method: 'DELETE',
    headers: await authHeaders(),
  })
}

// Rules
export type FilterAction = 'mark' | 'hide' | 'block'
export interface RemoteRule {
  id: string
  authorId: string
  platform?: PlatformId
  name: string
  description?: string
  action: FilterAction
  condition?: string
  screenNames?: string[]
  screenNameCount: number
  subscriberCount: number
  authorScreenName: string
  createdAt: string
  updatedAt: string
  authorName?: string | null
}

export async function searchRules(q?: string, limit = 20, offset = 0, platform?: PlatformId) {
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (platform) params.set('platform', platform)
  params.set('limit', String(limit))
  params.set('offset', String(offset))
  return request<RemoteRule[]>(`/api/rules?${params}`)
}

export async function getRecommendedRules(platform?: PlatformId) {
  const params = new URLSearchParams()
  if (platform) params.set('platform', platform)
  const qs = params.toString()
  return request<RemoteRule[]>(`/api/rules/recommended${qs ? `?${qs}` : ''}`)
}

export async function getRuleDetail(id: string, ifModifiedSince?: string) {
  const headers: Record<string, string> = {}
  if (ifModifiedSince) {
    headers['If-Modified-Since'] = new Date(ifModifiedSince).toUTCString()
  }
  return request<RemoteRule>(`/api/rules/${id}`, { headers })
}

export async function publishRule(body: {
  platform?: PlatformId
  name: string
  description?: string
  action?: string
  condition?: string
  screenNames?: string[]
  authorScreenName?: string
}) {
  return request<RemoteRule>('/api/rules', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
}

export async function updateRule(
  id: string,
  body: {
    name?: string
    description?: string
    action?: string
    condition?: string
    screenNames?: string[]
  },
) {
  return request<RemoteRule>(`/api/rules/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
}

export async function deleteRule(id: string) {
  return request(`/api/rules/${id}`, {
    method: 'DELETE',
    headers: await authHeaders(),
  })
}

export async function getMyRules() {
  return request<RemoteRule[]>('/api/me/rules', {
    headers: await authHeaders(),
  })
}

export async function getRuleScreenNames(id: string, version?: string): Promise<string[]> {
  const qs = version ? `?v=${encodeURIComponent(version)}` : ''
  const text = await requestText(`/api/rules/${id}/screen-names${qs}`, {
    headers: { Accept: 'text/plain' },
  })
  if (!text) return []
  return text.split('\n').filter(Boolean)
}

/**
 * Upload screen names using the text endpoint (1MB cap, single PUT).
 * Does a client-side size check before hitting the network so the user gets
 * immediate feedback on oversize rules.
 */
export async function updateRuleScreenNames(
  id: string,
  screenNames: string[],
  options?: { onProgress?: (progress: number) => void; signal?: AbortSignal },
): Promise<{ count: number }> {
  if (screenNames.length > MAX_SCREEN_NAMES_COUNT) {
    throw new ApiError(
      413,
      `Rule can't have more than ${MAX_SCREEN_NAMES_COUNT.toLocaleString()} users (current: ${screenNames.length.toLocaleString()}).`,
    )
  }

  options?.onProgress?.(0)
  const body = screenNames.join('\n')
  const result = await request<{ count: number }>(`/api/rules/${id}/screen-names/text`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'text/plain',
      ...(await authHeaders()),
    },
    body,
    signal: options?.signal,
  })
  options?.onProgress?.(1)
  return result
}

export async function subscribeRule(id: string) {
  return request(`/api/rules/${id}/subscribe`, {
    method: 'POST',
    headers: await authHeaders(),
  })
}

export async function unsubscribeRule(id: string) {
  return request(`/api/rules/${id}/subscribe`, {
    method: 'DELETE',
    headers: await authHeaders(),
  })
}

export async function syncSubscriptions(ruleIds: string[]) {
  return request<{ removed: number; remaining: number }>('/api/me/subscriptions/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ ruleIds }),
  })
}

// Signals — community country/region cache.
// Bypasses the generic `request()` helper: its `data ?? json` fallback would treat a
// deliberate `{ data: null }` ("not confirmed yet") as "no data field", returning the
// whole envelope instead of null.
// Each field: absent (key not present) = not yet confirmed by quorum, don't attempt to
// use it; `null` = confirmed BY quorum that this account genuinely has no value here
// (e.g. political/major-org accounts with no based_in, a "Web" source with no region);
// a real value = confirmed value. See filter-server's SignalsService.getConfirmed.
export interface RemoteSignal {
  basedIn?: { value: string; granularity: 'country' | 'region' } | null
  connectedRegion?: string | null
  connectedPlatform?: string | null
  likelyProxy?: boolean | null
}

export const SIGNALS_BATCH_SIZE = 50
export const SIGNALS_SUBMIT_BATCH_SIZE = 25

export interface SubmitSignalObservation {
  accountId: string
  basedIn?: string | null
  granularity?: 'country' | 'region' | null
  connectedRegion?: string | null
  connectedPlatform?: string | null
  likelyProxy?: boolean | null
}

export async function getSignal(accountId: string): Promise<RemoteSignal | null> {
  const res = await fetch(`${BASE_URL}/api/signals/${accountId}`)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiError(res.status, (body as any)?.error?.message || res.statusText)
  }
  const json = (await res.json()) as { data: RemoteSignal | null }
  return json.data ?? null
}

export async function getSignalsBatch(accountIds: string[]): Promise<Record<string, RemoteSignal | null>> {
  const uniqueIds = Array.from(new Set(accountIds.filter(Boolean)))
  if (uniqueIds.length === 0) return {}

  const out: Record<string, RemoteSignal | null> = {}
  for (let i = 0; i < uniqueIds.length; i += SIGNALS_BATCH_SIZE) {
    const chunk = uniqueIds.slice(i, i + SIGNALS_BATCH_SIZE)
    const res = await fetch(`${BASE_URL}/api/signals/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountIds: chunk }),
    })

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
      throw new ApiError(res.status, body?.error?.message || res.statusText)
    }

    const json = (await res.json()) as { data?: Record<string, RemoteSignal | null> }
    const data = json.data ?? {}
    for (const id of chunk) {
      out[id] = data[id] ?? null
    }
  }
  return out
}

export async function submitSignal(
  accountId: string,
  observerId: string,
  body: {
    basedIn?: string | null
    granularity?: 'country' | 'region' | null
    connectedRegion?: string | null
    connectedPlatform?: string | null
    likelyProxy?: boolean | null
  },
): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/signals/${accountId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Observer-Id': observerId },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}))
    throw new ApiError(res.status, (errBody as any)?.error?.message || res.statusText)
  }
}

export async function submitSignalsBatch(observerId: string, observations: SubmitSignalObservation[]): Promise<void> {
  if (observations.length === 0) return

  // Deduplicate by accountId (latest observation wins)
  const byAccount = new Map<string, SubmitSignalObservation>()
  for (const obs of observations) {
    if (!obs.accountId) continue
    byAccount.set(obs.accountId, obs)
  }
  const unique = Array.from(byAccount.values())
  if (unique.length === 0) return

  for (let i = 0; i < unique.length; i += SIGNALS_SUBMIT_BATCH_SIZE) {
    const chunk = unique.slice(i, i + SIGNALS_SUBMIT_BATCH_SIZE)
    const res = await fetch(`${BASE_URL}/api/signals/observations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Observer-Id': observerId },
      body: JSON.stringify({ observations: chunk }),
    })

    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: { message?: string } }
      throw new ApiError(res.status, errBody?.error?.message || res.statusText)
    }
  }
}

// AI Filtering (TypeSafe AI proxy + daily quota)

export interface RemoteAiCreditUsage {
  used: number
  limit: number
  remaining: number
  baseCostPerPost: number
  costPerTopic: number
}

export interface RemoteAiUsage {
  used: number
  limit: number
  remaining: number
  resetAt: string
  credits?: RemoteAiCreditUsage
}

export interface RemoteAiClassifyTopic {
  id: string
  instructions: string
  criteria?: {
    true?: string
    false?: string
  }
}

export interface RemoteAiClassifyResponse {
  scores: Array<Record<string, number>>
  usage: RemoteAiUsage
  quotaExhausted: boolean
  requestId?: string
  model?: string
}

export async function getAiUsage(): Promise<RemoteAiUsage> {
  return request<RemoteAiUsage>('/api/ai/usage', {
    headers: await authHeaders(),
  })
}

export async function classifyTweetsAi(body: {
  texts: string[]
  topics: RemoteAiClassifyTopic[]
  platform?: AiClassifyPlatform
}): Promise<RemoteAiClassifyResponse> {
  return request<RemoteAiClassifyResponse>('/api/ai/classify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
}

export async function reportAiFeedback(body: {
  platform?: AiClassifyPlatform
  topic: RemoteAiClassifyTopic
  text: string
  score: number
  threshold?: number
  wasExpanded?: boolean
  extensionVersion?: string
}): Promise<{ recorded: boolean }> {
  return request<{ recorded: boolean }>('/api/ai/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
}

// Billing & Subscriptions (extport via filter-server)

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled' | 'expired' | null

export interface PlanEntitlements {
  dailyAiLimit: number
  dailyAiCreditLimit?: number
  dailyAiTokenCap: number
  maxCustomAiTopics: number
  maxSubscribedRules: number
  askAiEnabled: boolean
  dailyAskAiLimit: number
}

export interface RemoteSubscriptionInfo {
  tier: 'free' | 'pro'
  active: boolean
  isPro: boolean
  status: SubscriptionStatus
  subscriptionId: string | null
  currentPeriodStart: string | null
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  entitlements: PlanEntitlements
  billingConfigured: boolean
  askAiUsage: RemoteAiUsage
}

export async function getSubscription(refresh = false): Promise<RemoteSubscriptionInfo> {
  const qs = refresh ? '?refresh=1' : ''
  return request<RemoteSubscriptionInfo>(`/api/billing/subscription${qs}`, {
    headers: await authHeaders(),
  })
}

export async function createCheckoutSession(body?: {
  interval?: 'monthly' | 'yearly'
  successUrl?: string
  cancelUrl?: string
}): Promise<{ action: 'checkout' | 'portal'; url: string; reason?: string }> {
  return request<{ action: 'checkout' | 'portal'; url: string; reason?: string }>('/api/billing/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body ?? {}),
  })
}

export async function createBillingPortalSession(body?: { returnUrl?: string }): Promise<{ url: string }> {
  return request<{ url: string }>('/api/billing/portal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body ?? {}),
  })
}

// Ask AI (Interactive rule authoring — Pro only)

export type AskAiToolName =
  | 'list_rules'
  | 'list_ai_topics'
  | 'fetch_samples'
  | 'evaluate_rule'
  | 'preview_ai_topic'
  | 'set_rule_preview'

export interface AskAiMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface AskAiRawToolCall {
  id: string
  type: 'function'
  function: {
    name: AskAiToolName
    arguments: string
  }
}

export interface AskAiToolCall {
  id: string
  name: AskAiToolName
  arguments: Record<string, unknown>
}

export type AskAiAgentTraceMessage =
  | {
      role: 'assistant'
      content?: string | null
      tool_calls: AskAiRawToolCall[]
    }
  | {
      role: 'tool'
      tool_call_id: string
      name: AskAiToolName
      content: string
    }

export interface AskAiRuleDraft {
  mode?: 'create' | 'update'
  targetId?: string
  enabled?: boolean
  name: string
  description?: string
  platform: PlatformId
  action: FilterAction
  condition: string
}

export interface AskAiRuleCard extends AskAiRuleDraft {
  kind: 'rule'
}

export interface AskAiBuiltinTopicCard {
  kind: 'builtin_ai_topic'
  topicId: string
  enabled?: boolean
  threshold?: number
  reason?: string
}

export interface AskAiCustomTopicCard {
  kind: 'custom_ai_topic'
  mode?: 'create' | 'update'
  targetId?: string
  enabled?: boolean
  threshold?: number
  name: string
  description?: string
  prompt: string
  criteria?: {
    true?: string
    false?: string
  }
}

export type AskAiCard = AskAiRuleCard | AskAiBuiltinTopicCard | AskAiCustomTopicCard

export interface AskAiSampleFeedbackItem {
  summary: string
  fields: Record<string, unknown>
}

export interface AskAiFinalRuleResponse {
  status?: 'final'
  reply: string
  cards: AskAiCard[]
  draft?: AskAiRuleDraft
  retries: number
  usage: RemoteAiUsage
}

export interface AskAiToolCallsResponse {
  status: 'tool_calls'
  runId: string
  continuationToken: string
  step: number
  maxSteps: number
  toolCalls: AskAiToolCall[]
  assistantMessage: {
    role: 'assistant'
    content: string | null
    tool_calls: AskAiRawToolCall[]
  }
  usage: RemoteAiUsage
}

export type AskAiRuleResponse = AskAiFinalRuleResponse | AskAiToolCallsResponse

export interface AskAiRuleRequestBody {
  platform?: PlatformId
  activePlatform?: PlatformId
  enableTools?: boolean
  continuationToken?: string
  agentMessages?: AskAiAgentTraceMessage[]
  messages: AskAiMessage[]
  currentDraft?: {
    platform?: PlatformId
    name?: string
    description?: string
    action?: FilterAction
    condition?: string
  }
  validationError?: string
  sampleFeedback?: {
    falsePositives?: AskAiSampleFeedbackItem[]
    falseNegatives?: AskAiSampleFeedbackItem[]
  }
}

export async function askAiRule(body: AskAiRuleRequestBody): Promise<AskAiRuleResponse> {
  return request<AskAiRuleResponse>('/api/ai/ask-rule', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
}
