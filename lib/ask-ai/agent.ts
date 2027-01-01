import {
  askAiRule,
  type AskAiAgentTraceMessage,
  type AskAiCard,
  type AskAiFinalRuleResponse,
  type AskAiMessage,
  type AskAiRuleCard,
  type AskAiRuleRequestBody,
  type AskAiRuleResponse,
  type AskAiSampleFeedbackItem,
  type AskAiToolCall,
  type AskAiToolName,
  type RemoteAiUsage,
} from '@/lib/api/filter-server'
import { DEFAULT_AI_THRESHOLD } from '@/lib/ai/presets'
import { previewTopicOnTexts } from '@/lib/ai/provider'
import { getAiSettings } from '@/lib/ai/settings'
import type { AiTopicConfig } from '@/lib/ai/types'
import { getMergedRules } from '@/lib/db'
import { messager, type RulePreviewInput } from '@/lib/message'
import type { FilterAction } from '@/lib/rules/types'
import { isActivePlatform, PLATFORM_META, type ActivePlatformId } from '@/lib/sites/types'
import { summarizeAiTopicForAgent, summarizeRuleForAgent } from './apply-card'
import { collectPlatformSamples, type CollectedSamplesResult } from './multipage'
import { evaluateRuleOnSamples, type AskAiSample } from './samples'
import { validateRuleDraft } from './validator'

const MAX_CLIENT_LOOP_STEPS = 8
const TOOL_TIMEOUT_MS = 20_000

export interface AgentStepLog {
  id: string
  tool: AskAiToolName
  status: 'running' | 'done' | 'error'
  label: string
  detail?: string
}

export interface AskAiAgentDeps {
  askAiStep: (body: AskAiRuleRequestBody) => Promise<AskAiRuleResponse>
  getMergedRules: typeof getMergedRules
  getAiSettings: typeof getAiSettings
  getActiveTabInfo: () => Promise<{ platform: ActivePlatformId | null; url?: string }>
  getLivePageSamples: (platform: ActivePlatformId) => Promise<AskAiSample[]>
  collectSamples: typeof collectPlatformSamples
  previewTopicOnTexts: typeof previewTopicOnTexts
  setRulePreview: (input: RulePreviewInput | null) => Promise<{ matchedCount: number; total: number }>
}

const defaultAgentDeps: AskAiAgentDeps = {
  askAiStep: askAiRule,
  getMergedRules,
  getAiSettings,
  getActiveTabInfo: async () => {
    try {
      return await messager.sendMessage('getActiveTabInfo', undefined)
    } catch {
      return { platform: null }
    }
  },
  getLivePageSamples: async (platform) => {
    try {
      const live = await messager.sendMessage('getLivePageSamples', platform)
      return Array.isArray(live) ? live : []
    } catch {
      return []
    }
  },
  collectSamples: collectPlatformSamples,
  previewTopicOnTexts,
  setRulePreview: async (input) => {
    try {
      return await messager.sendMessage('setRulePreview', input)
    } catch {
      return { matchedCount: 0, total: 0 }
    }
  },
}

export interface RunAskAiAgentLoopInput {
  messages: AskAiMessage[]
  explicitPlatform?: ActivePlatformId
  activePlatform?: ActivePlatformId | null
  currentDraft?: AskAiRuleCard
  sampleFeedback?: {
    falsePositives?: AskAiSampleFeedbackItem[]
    falseNegatives?: AskAiSampleFeedbackItem[]
  }
  onStepUpdate?: (steps: AgentStepLog[]) => void
  deps?: Partial<AskAiAgentDeps>
}

export interface AskAiAgentRunResult {
  reply: string
  cards: AskAiCard[]
  retries: number
  usage: RemoteAiUsage
  steps: AgentStepLog[]
  samplePools: Partial<Record<ActivePlatformId, CollectedSamplesResult>>
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms)
    promise.then(
      (val) => {
        clearTimeout(timer)
        resolve(val)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

function resolvePlatformArg(raw: unknown, fallback: ActivePlatformId): ActivePlatformId {
  return typeof raw === 'string' && isActivePlatform(raw) ? raw : fallback
}

function compactSampleForAgent(sample: AskAiSample) {
  if (sample.platform === 'x' && sample.tweetData) {
    return {
      id: sample.id,
      author: sample.author,
      text: sample.summary.slice(0, 180),
      followers: sample.tweetData.followerCount,
      blue: sample.tweetData.isBlueVerified,
      reply: sample.tweetData.isReply,
      promoted: sample.tweetData.isPromoted,
    }
  }
  const fi = sample.feedItem
  return {
    id: sample.id,
    kind: fi?.kind ?? 'post',
    title: sample.title ?? sample.summary.slice(0, 180),
    ...(fi?.text && fi.text !== sample.title ? { text: fi.text.slice(0, 140) } : {}),
    author: sample.author,
    ...(fi?.domain ? { domain: fi.domain } : {}),
    ...(fi?.community ? { community: fi.community } : {}),
    ...(typeof fi?.score === 'number' ? { score: fi.score } : {}),
    ...(fi?.isPromoted ? { promoted: true } : {}),
  }
}

function sampleSearchableText(sample: AskAiSample): string {
  const parts: string[] = [sample.summary, sample.title ?? '', sample.author, sample.meta ?? '']
  if (sample.feedItem) {
    parts.push(sample.feedItem.text, sample.feedItem.domain ?? '', sample.feedItem.url ?? '')
  }
  if (sample.tweetData) {
    parts.push(sample.tweetData.text, sample.tweetData.bio ?? '')
  }
  return parts.join(' ').toLowerCase()
}

function selectAiPreviewBatch(samples: AskAiSample[], sampleSize: number, focusTerms: string[]): AskAiSample[] {
  if (samples.length <= sampleSize) return samples
  if (focusTerms.length === 0) return samples.slice(0, sampleSize)

  const lowerTerms = focusTerms.map((t) => t.trim().toLowerCase()).filter(Boolean)
  if (lowerTerms.length === 0) return samples.slice(0, sampleSize)

  const focused: AskAiSample[] = []
  const others: AskAiSample[] = []
  for (const sample of samples) {
    const hay = sampleSearchableText(sample)
    if (lowerTerms.some((term) => hay.includes(term))) focused.push(sample)
    else others.push(sample)
  }

  const maxFocused = Math.ceil(sampleSize * 0.65)
  const pickedFocused = focused.slice(0, maxFocused)
  const remaining = sampleSize - pickedFocused.length
  const pickedOthers = others.slice(0, remaining)
  // If there were fewer negative controls than remaining slots, backfill with extra focused items
  const backfill =
    pickedFocused.length + pickedOthers.length < sampleSize
      ? focused.slice(
          pickedFocused.length,
          pickedFocused.length + (sampleSize - pickedFocused.length - pickedOthers.length),
        )
      : []
  return [...pickedFocused, ...pickedOthers, ...backfill]
}

function formatPagesLabel(pagesFetched: number[]): string {
  if (pagesFetched.length === 0) return ''
  if (pagesFetched.length === 1) return `page ${pagesFetched[0]}`
  return `pages ${pagesFetched[0]}–${pagesFetched[pagesFetched.length - 1]}`
}

function initialStepLabel(call: AskAiToolCall, fallbackPlatform: ActivePlatformId): string {
  const args = call.arguments
  switch (call.name) {
    case 'list_rules': {
      const p =
        typeof args.platform === 'string' && isActivePlatform(args.platform)
          ? PLATFORM_META[args.platform].shortName
          : null
      return p ? `Reading saved ${p} rules...` : 'Reading saved rules...'
    }
    case 'list_ai_topics':
      return 'Reading AI semantic filters...'
    case 'fetch_samples': {
      const p = resolvePlatformArg(args.platform, fallbackPlatform)
      const pages = typeof args.pages === 'number' ? Math.max(1, Math.min(5, Math.floor(args.pages))) : 3
      const multi = p === 'hackernews' || p === 'reddit'
      return multi
        ? `Collecting ${PLATFORM_META[p].name} samples (pages 1–${pages})...`
        : `Collecting ${PLATFORM_META[p].name} samples...`
    }
    case 'evaluate_rule': {
      const p = resolvePlatformArg(args.platform, fallbackPlatform)
      return `Testing rule on ${PLATFORM_META[p].name} samples...`
    }
    case 'preview_ai_topic': {
      const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'AI filter'
      return `Testing "${name}" on real samples...`
    }
    case 'set_rule_preview':
      return typeof args.condition === 'string' && args.condition.trim()
        ? 'Highlighting live page preview...'
        : 'Clearing live page preview...'
  }
}

export async function runAskAiAgentLoop(input: RunAskAiAgentLoopInput): Promise<AskAiAgentRunResult> {
  const deps: AskAiAgentDeps = { ...defaultAgentDeps, ...input.deps }
  const fallbackPlatform: ActivePlatformId =
    input.explicitPlatform ??
    (input.currentDraft && isActivePlatform(input.currentDraft.platform) ? input.currentDraft.platform : null) ??
    input.activePlatform ??
    'x'

  const steps: AgentStepLog[] = []
  const samplePools: Partial<Record<ActivePlatformId, CollectedSamplesResult>> = {}
  const agentMessages: AskAiAgentTraceMessage[] = []

  const emitSteps = () => {
    input.onStepUpdate?.(steps.map((s) => ({ ...s })))
  }

  let cachedActiveTabInfo: { platform: ActivePlatformId | null; url?: string } | null = null
  const getActiveUrlForPlatform = async (platform: ActivePlatformId): Promise<string | undefined> => {
    if (!cachedActiveTabInfo) {
      cachedActiveTabInfo = await deps.getActiveTabInfo().catch(() => ({ platform: null }))
    }
    return cachedActiveTabInfo.platform === platform ? cachedActiveTabInfo.url : undefined
  }

  const ensureSamples = async (
    platform: ActivePlatformId,
    opts?: {
      pages?: number
      source?: 'auto' | 'active_tab' | 'multipage' | 'builtin'
      limit?: number
      force?: boolean
    },
  ): Promise<CollectedSamplesResult> => {
    if (!opts?.force && samplePools[platform]) {
      return samplePools[platform]!
    }
    const activeUrl = await getActiveUrlForPlatform(platform)
    const collected = await deps.collectSamples({
      platform,
      pages: opts?.pages ?? (platform === 'hackernews' ? 3 : 2),
      source: opts?.source ?? 'auto',
      limit: opts?.limit ?? 100,
      activeUrl,
      getLiveSamples: deps.getLivePageSamples,
    })
    samplePools[platform] = collected
    return collected
  }

  const executeTool = async (call: AskAiToolCall): Promise<Record<string, unknown>> => {
    const stepEntry: AgentStepLog = {
      id: call.id,
      tool: call.name,
      status: 'running',
      label: initialStepLabel(call, fallbackPlatform),
    }
    steps.push(stepEntry)
    emitSteps()

    try {
      const args = call.arguments
      let result: Record<string, unknown>

      switch (call.name) {
        case 'list_rules': {
          const allRules = await withTimeout(deps.getMergedRules(), TOOL_TIMEOUT_MS, 'list_rules')
          const filterPlatform =
            typeof args.platform === 'string' && isActivePlatform(args.platform) ? args.platform : undefined
          const onlyEnabled = typeof args.onlyEnabled === 'boolean' ? args.onlyEnabled : false
          const filtered = allRules.filter((r) => {
            if (filterPlatform && r.platform !== filterPlatform) return false
            if (onlyEnabled && !r.enabled) return false
            return true
          })
          const enabledCount = filtered.filter((r) => r.enabled).length
          stepEntry.status = 'done'
          stepEntry.label = filterPlatform
            ? `Read ${filtered.length} ${PLATFORM_META[filterPlatform].shortName} rule${filtered.length === 1 ? '' : 's'} (${enabledCount} enabled)`
            : `Read ${filtered.length} saved rule${filtered.length === 1 ? '' : 's'} (${enabledCount} enabled)`
          result = {
            total: filtered.length,
            enabledCount,
            rules: filtered.slice(0, 60).map(summarizeRuleForAgent),
          }
          break
        }

        case 'list_ai_topics': {
          const settings = await withTimeout(deps.getAiSettings(), TOOL_TIMEOUT_MS, 'list_ai_topics')
          const onlyEnabled = typeof args.onlyEnabled === 'boolean' ? args.onlyEnabled : false
          const filtered = settings.topics.filter((t) => (!onlyEnabled ? true : t.enabled))
          const enabledCount = filtered.filter((t) => t.enabled).length
          stepEntry.status = 'done'
          stepEntry.label = `Read ${filtered.length} AI filter${filtered.length === 1 ? '' : 's'} (${enabledCount} enabled)`
          result = {
            total: filtered.length,
            enabledCount,
            defaultDisplayMode: settings.defaultDisplayMode,
            topics: filtered.map(summarizeAiTopicForAgent),
          }
          break
        }

        case 'fetch_samples': {
          const platform = resolvePlatformArg(args.platform, fallbackPlatform)
          const pages = typeof args.pages === 'number' ? Math.max(1, Math.min(5, Math.floor(args.pages))) : 3
          const source =
            args.source === 'active_tab' ||
            args.source === 'multipage' ||
            args.source === 'builtin' ||
            args.source === 'auto'
              ? args.source
              : 'auto'
          const limit = typeof args.limit === 'number' ? Math.max(10, Math.min(150, Math.floor(args.limit))) : 100
          const collected = await withTimeout(
            ensureSamples(platform, { pages, source, limit, force: true }),
            TOOL_TIMEOUT_MS,
            'fetch_samples',
          )
          const pagesText = formatPagesLabel(collected.pagesFetched)
          stepEntry.status = 'done'
          stepEntry.label =
            collected.origin === 'builtin'
              ? `Loaded ${collected.totalCount} built-in ${PLATFORM_META[platform].name} samples`
              : `Collected ${collected.totalCount} ${PLATFORM_META[platform].name} items${pagesText ? ` (${pagesText})` : ''}`
          if (collected.warning) stepEntry.detail = collected.warning
          result = {
            platform,
            sampleOrigin: collected.origin,
            pagesFetched: collected.pagesFetched,
            ...(collected.listing ? { listing: collected.listing } : {}),
            liveCount: collected.liveCount,
            multipageCount: collected.multipageCount,
            totalSamples: collected.totalCount,
            ...(collected.warning ? { warning: collected.warning } : {}),
            preview: collected.samples.slice(0, 25).map(compactSampleForAgent),
          }
          break
        }

        case 'evaluate_rule': {
          const platform = resolvePlatformArg(args.platform, fallbackPlatform)
          const condition = typeof args.condition === 'string' ? args.condition.trim() : ''
          const rawAction = args.action
          const action: FilterAction =
            rawAction === 'hide' || rawAction === 'block' || rawAction === 'mark' ? rawAction : 'mark'

          const validation = validateRuleDraft(platform, condition, action)
          if (!validation.valid) {
            stepEntry.status = 'error'
            stepEntry.label = `Rule validation failed (${validation.errors.length} error${validation.errors.length === 1 ? '' : 's'})`
            stepEntry.detail = validation.errors[0]
            result = {
              valid: false,
              platform,
              condition,
              action,
              validationErrors: validation.errors,
            }
            break
          }

          const pool = await withTimeout(ensureSamples(platform), TOOL_TIMEOUT_MS, 'evaluate_rule:samples')
          const report = evaluateRuleOnSamples(platform, condition, pool.samples)

          const rawWatchTerms = Array.isArray(args.watchTerms)
            ? args.watchTerms.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 20)
            : []
          const lowerTerms = rawWatchTerms.map((t) => t.trim().toLowerCase())
          const potentialFalseNegatives =
            lowerTerms.length > 0
              ? report.unmatched
                  .filter((s) => {
                    const hay = sampleSearchableText(s)
                    return lowerTerms.some((term) => hay.includes(term))
                  })
                  .slice(0, 15)
                  .map(compactSampleForAgent)
              : []

          const pagesText = formatPagesLabel(pool.pagesFetched)
          stepEntry.status = 'done'
          stepEntry.label = `Tested rule: ${report.matchedCount} / ${report.total} matched on ${PLATFORM_META[platform].shortName}${pagesText ? ` (${pagesText})` : ''}`
          if (potentialFalseNegatives.length > 0) {
            stepEntry.detail = `${potentialFalseNegatives.length} potential miss(es) flagged`
          }

          result = {
            valid: true,
            platform,
            condition,
            action,
            sampleOrigin: pool.origin,
            pagesFetched: pool.pagesFetched,
            totalSamples: report.total,
            matchedCount: report.matchedCount,
            matchRatePct: report.total > 0 ? Math.round((report.matchedCount / report.total) * 1000) / 10 : 0,
            matchedExamples: report.matched.slice(0, 15).map(compactSampleForAgent),
            unmatchedExamples: report.unmatched.slice(0, 12).map(compactSampleForAgent),
            ...(potentialFalseNegatives.length > 0 ? { potentialFalseNegatives } : {}),
          }
          break
        }

        case 'preview_ai_topic': {
          const platform = resolvePlatformArg(args.platform, fallbackPlatform)
          const name =
            typeof args.name === 'string' && args.name.trim() ? args.name.trim().slice(0, 48) : 'Custom AI Filter'
          const prompt = typeof args.prompt === 'string' ? args.prompt.trim().slice(0, 300) : ''
          if (!prompt) {
            stepEntry.status = 'error'
            stepEntry.label = 'AI preview failed: empty prompt'
            result = { ok: false, error: 'prompt is required' }
            break
          }
          const threshold =
            typeof args.threshold === 'number' && args.threshold >= 0.1 && args.threshold <= 0.99
              ? args.threshold
              : DEFAULT_AI_THRESHOLD
          const sampleSize =
            typeof args.sampleSize === 'number' ? Math.max(5, Math.min(20, Math.floor(args.sampleSize))) : 15
          const focusTerms = Array.isArray(args.focusTerms)
            ? args.focusTerms.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 15)
            : []
          const rawCrit =
            args.criteria && typeof args.criteria === 'object' ? (args.criteria as Record<string, unknown>) : undefined
          const trueCrit = typeof rawCrit?.true === 'string' && rawCrit.true.trim() ? rawCrit.true.trim() : undefined
          const falseCrit =
            typeof rawCrit?.false === 'string' && rawCrit.false.trim() ? rawCrit.false.trim() : undefined

          const pool = await withTimeout(ensureSamples(platform), TOOL_TIMEOUT_MS, 'preview_ai_topic:samples')
          const batch = selectAiPreviewBatch(pool.samples, sampleSize, focusTerms)
          const draftTopic: AiTopicConfig = {
            id: 'ask_ai_preview_topic',
            name,
            description: prompt,
            prompt,
            ...(trueCrit || falseCrit
              ? { criteria: { ...(trueCrit ? { true: trueCrit } : {}), ...(falseCrit ? { false: falseCrit } : {}) } }
              : {}),
            enabled: true,
            threshold,
            negativeExamples: [],
            matched: 0,
          }

          const previewRes = await withTimeout(
            deps.previewTopicOnTexts(
              batch.map((s) => s.summary),
              draftTopic,
              platform,
            ),
            TOOL_TIMEOUT_MS,
            'preview_ai_topic',
          )

          if (previewRes.authRequired || previewRes.quotaExhausted || previewRes.error) {
            stepEntry.status = 'error'
            const errMsg = previewRes.authRequired
              ? 'Sign in or configure a BYOK API key to preview AI filter'
              : previewRes.quotaExhausted
                ? 'Daily AI classification quota reached'
                : (previewRes.error ?? 'AI preview failed')
            stepEntry.label = `AI preview skipped: ${errMsg}`
            result = {
              ok: false,
              error: errMsg,
              authRequired: Boolean(previewRes.authRequired),
              quotaExhausted: Boolean(previewRes.quotaExhausted),
            }
            break
          }

          const scored = batch.map((sample, idx) => ({
            sample,
            score: Math.round((previewRes.scores[idx] ?? 0) * 1000) / 1000,
          }))
          const matched = scored.filter((item) => item.score >= threshold)
          const unmatched = scored.filter((item) => item.score < threshold)

          stepEntry.status = 'done'
          stepEntry.label = `AI preview "${name}": ${matched.length} / ${batch.length} matched on ${PLATFORM_META[platform].shortName}`
          result = {
            ok: true,
            platform,
            sampleOrigin: pool.origin,
            pagesFetched: pool.pagesFetched,
            totalPoolSamples: pool.totalCount,
            totalTested: batch.length,
            threshold,
            matchedCount: matched.length,
            matchedExamples: matched.slice(0, 12).map(({ sample, score }) => ({
              ...compactSampleForAgent(sample),
              score,
            })),
            unmatchedExamples: unmatched.slice(0, 10).map(({ sample, score }) => ({
              ...compactSampleForAgent(sample),
              score,
            })),
          }
          break
        }

        case 'set_rule_preview': {
          const platform = resolvePlatformArg(args.platform, fallbackPlatform)
          const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : 'Ask AI Preview'
          const condition = typeof args.condition === 'string' ? args.condition.trim() : ''
          const rawAction = args.action
          const action: FilterAction =
            rawAction === 'hide' || rawAction === 'block' || rawAction === 'mark' ? rawAction : 'mark'

          if (!condition) {
            await withTimeout(deps.setRulePreview(null), TOOL_TIMEOUT_MS, 'set_rule_preview')
            stepEntry.status = 'done'
            stepEntry.label = 'Cleared live page preview'
            result = { cleared: true }
            break
          }

          const validation = validateRuleDraft(platform, condition, action)
          if (!validation.valid) {
            stepEntry.status = 'error'
            stepEntry.label = 'Skipped live preview (invalid expression)'
            result = { ok: false, validationErrors: validation.errors }
            break
          }

          const preview = await withTimeout(
            deps.setRulePreview({ platform, name, action, condition }),
            TOOL_TIMEOUT_MS,
            'set_rule_preview',
          )
          stepEntry.status = 'done'
          stepEntry.label =
            preview.total > 0
              ? `Highlighted ${preview.matchedCount} / ${preview.total} items on active ${PLATFORM_META[platform].shortName} tab`
              : `No active ${PLATFORM_META[platform].shortName} tab to highlight`
          result = {
            ok: true,
            platform,
            matchedCount: preview.matchedCount,
            total: preview.total,
          }
          break
        }
      }

      emitSteps()
      return result
    } catch (err) {
      stepEntry.status = 'error'
      stepEntry.detail = err instanceof Error ? err.message : String(err)
      stepEntry.label = `${stepEntry.tool} failed`
      emitSteps()
      return {
        ok: false,
        error: stepEntry.detail,
      }
    }
  }

  let continuationToken: string | undefined
  let finalResponse: AskAiFinalRuleResponse | null = null

  for (let loopStep = 0; loopStep <= MAX_CLIENT_LOOP_STEPS; loopStep++) {
    const reqBody: AskAiRuleRequestBody = {
      platform: input.explicitPlatform,
      activePlatform: input.activePlatform ?? undefined,
      enableTools: true,
      messages: input.messages,
      ...(continuationToken ? { continuationToken, agentMessages } : {}),
      ...(input.currentDraft
        ? {
            currentDraft: {
              platform: input.currentDraft.platform,
              name: input.currentDraft.name,
              description: input.currentDraft.description,
              action: input.currentDraft.action,
              condition: input.currentDraft.condition,
            },
          }
        : {}),
      ...(input.sampleFeedback ? { sampleFeedback: input.sampleFeedback } : {}),
    }

    const res = await deps.askAiStep(reqBody)

    if (res.status === 'tool_calls') {
      continuationToken = res.continuationToken
      agentMessages.push(res.assistantMessage)

      for (const call of res.toolCalls) {
        const toolResult = await executeTool(call)
        agentMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.name,
          content: JSON.stringify(toolResult),
        })
      }
      continue
    }

    finalResponse = res
    break
  }

  if (!finalResponse) {
    throw new Error('Ask AI agent loop exceeded maximum client steps without a final response')
  }

  // Exact client-side AST validation safety net for returned rule cards (1 retry if needed)
  const ruleCards = finalResponse.cards.filter((c): c is AskAiRuleCard => c.kind === 'rule')
  const clientErrors: string[] = []
  for (const rc of ruleCards) {
    const p: ActivePlatformId = isActivePlatform(rc.platform) ? rc.platform : 'x'
    const check = validateRuleDraft(p, rc.condition, rc.action)
    if (!check.valid) {
      clientErrors.push(...check.errors)
    }
  }

  if (clientErrors.length > 0) {
    const firstRule = ruleCards[0]
    const retryRes = await deps.askAiStep({
      platform: firstRule?.platform ?? input.explicitPlatform,
      activePlatform: input.activePlatform ?? undefined,
      enableTools: false,
      messages: input.messages,
      currentDraft: firstRule
        ? {
            platform: firstRule.platform,
            name: firstRule.name,
            description: firstRule.description,
            action: firstRule.action,
            condition: firstRule.condition,
          }
        : undefined,
      validationError: clientErrors.join('\n'),
    })
    if (retryRes.status !== 'tool_calls') {
      finalResponse = retryRes
    }
  }

  return {
    reply: finalResponse.reply,
    cards: finalResponse.cards,
    retries: finalResponse.retries,
    usage: finalResponse.usage,
    steps,
    samplePools,
  }
}
