import { ulid } from 'ulid'
import type { AskAiBuiltinTopicCard, AskAiCustomTopicCard, AskAiRuleCard } from '@/lib/api/filter-server'
import { DEFAULT_AI_THRESHOLD } from '@/lib/ai/presets'
import { getAiSettings, saveAiSettings } from '@/lib/ai/settings'
import type { AiFilterSettings, AiTopicConfig } from '@/lib/ai/types'
import {
  addCustomRule,
  deleteCustomRule,
  getCustomRule,
  getMergedRules,
  setRuleConfig,
  updateCustomRule,
} from '@/lib/db'
import type { CustomRule, FilterAction, FilterRule, RuleConfig } from '@/lib/rules/types'
import { isActivePlatform, PLATFORM_META, type ActivePlatformId } from '@/lib/sites/types'
import { notifyChange } from '@/lib/storage'

export interface RuleCardStoreDeps {
  getCustomRule: typeof getCustomRule
  getMergedRules: typeof getMergedRules
  addCustomRule: typeof addCustomRule
  updateCustomRule: typeof updateCustomRule
  deleteCustomRule: typeof deleteCustomRule
  setRuleConfig: typeof setRuleConfig
  notifyChange: typeof notifyChange
}

const defaultRuleStoreDeps: RuleCardStoreDeps = {
  getCustomRule,
  getMergedRules,
  addCustomRule,
  updateCustomRule,
  deleteCustomRule,
  setRuleConfig,
  notifyChange,
}

export type RuleCardRollbackSnapshot =
  | {
      kind: 'created'
      ruleId: string
    }
  | {
      kind: 'updated'
      beforeRule: CustomRule
      beforeConfig: RuleConfig
    }

export interface RuleCardApplyResult {
  mode: 'create' | 'update'
  ruleId: string
  platform: ActivePlatformId
  name: string
  rollback: RuleCardRollbackSnapshot
}

export async function applyRuleCard(
  card: AskAiRuleCard,
  deps: RuleCardStoreDeps = defaultRuleStoreDeps,
): Promise<RuleCardApplyResult> {
  const platform: ActivePlatformId = isActivePlatform(card.platform) ? card.platform : 'x'
  const action: FilterAction = !PLATFORM_META[platform].supportsBlock && card.action === 'block' ? 'hide' : card.action
  const name = card.name.trim() || 'AI Generated Rule'
  const description = card.description?.trim() || undefined
  const condition = card.condition.trim()

  if (card.mode === 'update' && card.targetId) {
    const [existing, merged] = await Promise.all([deps.getCustomRule(card.targetId), deps.getMergedRules()])
    if (!existing) {
      throw new Error(`Rule "${card.targetId}" no longer exists. Switch to creating a new rule instead.`)
    }
    const mergedEntry = merged.find((r) => r.id === existing.id)
    const beforeConfig: RuleConfig = {
      enabled: mergedEntry?.enabled ?? true,
      ...(mergedEntry?.actionOverride ? { actionOverride: mergedEntry.actionOverride } : {}),
    }
    const beforeRule: CustomRule = {
      ...existing,
      ...(existing.source ? { source: { ...existing.source } } : {}),
    }

    const nextEnabled = card.enabled ?? beforeConfig.enabled
    if (existing.source?.type === 'subscribed') {
      const normalizedCondition = (existing.condition ?? '').trim()
      if (condition !== normalizedCondition) {
        throw new Error('Subscribed rules cannot have their condition modified locally. Create a local rule instead.')
      }
      await deps.setRuleConfig(existing.id, {
        enabled: nextEnabled,
        actionOverride: action !== existing.action ? action : undefined,
      })
    } else {
      await deps.updateCustomRule({
        ...existing,
        platform,
        name,
        description,
        action,
        condition,
      })
      await deps.setRuleConfig(existing.id, {
        enabled: nextEnabled,
        actionOverride: undefined,
      })
    }

    await deps.notifyChange('rules')
    return {
      mode: 'update',
      ruleId: existing.id,
      platform,
      name,
      rollback: {
        kind: 'updated',
        beforeRule,
        beforeConfig,
      },
    }
  }

  const ruleId = ulid()
  await deps.addCustomRule(
    {
      id: ruleId,
      platform,
      name,
      description,
      action,
      condition,
      source: { type: 'local' },
    },
    { enabled: card.enabled ?? true },
  )
  await deps.notifyChange('rules')

  return {
    mode: 'create',
    ruleId,
    platform,
    name,
    rollback: {
      kind: 'created',
      ruleId,
    },
  }
}

export async function rollbackRuleCard(
  snapshot: RuleCardRollbackSnapshot,
  deps: RuleCardStoreDeps = defaultRuleStoreDeps,
): Promise<void> {
  if (snapshot.kind === 'created') {
    await deps.deleteCustomRule(snapshot.ruleId)
  } else {
    await deps.updateCustomRule(snapshot.beforeRule)
    await deps.setRuleConfig(snapshot.beforeRule.id, snapshot.beforeConfig)
  }
  await deps.notifyChange('rules')
}

export interface AiTopicStoreDeps {
  getAiSettings: typeof getAiSettings
  saveAiSettings: typeof saveAiSettings
  notifyChange: typeof notifyChange
}

const defaultAiTopicStoreDeps: AiTopicStoreDeps = {
  getAiSettings,
  saveAiSettings,
  notifyChange,
}

export type AiTopicRollbackSnapshot =
  | {
      kind: 'created'
      topicId: string
    }
  | {
      kind: 'updated'
      beforeTopic: AiTopicConfig
    }

export interface AiTopicApplyResult {
  mode: 'create' | 'update'
  topic: AiTopicConfig
  nextSettings: AiFilterSettings
  rollback: AiTopicRollbackSnapshot
}

function cloneTopic(topic: AiTopicConfig): AiTopicConfig {
  return {
    ...topic,
    ...(topic.criteria ? { criteria: { ...topic.criteria } } : {}),
    negativeExamples: [...topic.negativeExamples],
  }
}

export async function applyCustomAiTopicCard(
  card: AskAiCustomTopicCard,
  deps: AiTopicStoreDeps = defaultAiTopicStoreDeps,
): Promise<AiTopicApplyResult> {
  const name = card.name.trim().slice(0, 48)
  const prompt = card.prompt.trim().slice(0, 300)
  if (!name || !prompt) {
    throw new Error('Topic name and prompt are required')
  }

  const latest = await deps.getAiSettings()
  const trueCrit = card.criteria?.true?.trim()
  const falseCrit = card.criteria?.false?.trim()
  const criteria =
    trueCrit || falseCrit
      ? {
          ...(trueCrit ? { true: trueCrit } : {}),
          ...(falseCrit ? { false: falseCrit } : {}),
        }
      : undefined

  if (card.mode === 'update' && card.targetId) {
    const existing = latest.topics.find((t) => t.id === card.targetId)
    if (!existing) {
      throw new Error(`AI filter "${card.targetId}" no longer exists.`)
    }
    if (existing.presetId) {
      throw new Error(`"${existing.name}" is a built-in AI filter and cannot be overwritten as a custom topic.`)
    }
    const beforeTopic = cloneTopic(existing)
    const updatedTopic: AiTopicConfig = {
      ...existing,
      name,
      description: card.description?.trim() || prompt,
      prompt,
      criteria,
      enabled: card.enabled ?? existing.enabled,
      threshold: typeof card.threshold === 'number' ? card.threshold : existing.threshold,
    }
    const nextSettings: AiFilterSettings = {
      ...latest,
      topics: latest.topics.map((t) => (t.id === existing.id ? updatedTopic : t)),
    }
    await deps.saveAiSettings(nextSettings)
    await deps.notifyChange('ai')
    return {
      mode: 'update',
      topic: updatedTopic,
      nextSettings,
      rollback: {
        kind: 'updated',
        beforeTopic,
      },
    }
  }

  const newTopic: AiTopicConfig = {
    id: `custom_${ulid().toLowerCase()}`,
    name,
    description: card.description?.trim() || prompt,
    prompt,
    ...(criteria ? { criteria } : {}),
    enabled: card.enabled ?? true,
    threshold: typeof card.threshold === 'number' ? card.threshold : DEFAULT_AI_THRESHOLD,
    negativeExamples: [],
    matched: 0,
  }
  const nextSettings: AiFilterSettings = {
    ...latest,
    topics: [...latest.topics, newTopic],
  }
  await deps.saveAiSettings(nextSettings)
  await deps.notifyChange('ai')
  return {
    mode: 'create',
    topic: newTopic,
    nextSettings,
    rollback: {
      kind: 'created',
      topicId: newTopic.id,
    },
  }
}

export async function applyBuiltinAiTopicCard(
  card: AskAiBuiltinTopicCard,
  deps: AiTopicStoreDeps = defaultAiTopicStoreDeps,
): Promise<AiTopicApplyResult> {
  const latest = await deps.getAiSettings()
  const existing = latest.topics.find((t) => t.id === card.topicId)
  if (!existing) {
    throw new Error(`Built-in AI filter "${card.topicId}" was not found.`)
  }
  const beforeTopic = cloneTopic(existing)
  const updatedTopic: AiTopicConfig = {
    ...existing,
    enabled: card.enabled ?? true,
    threshold: typeof card.threshold === 'number' ? card.threshold : existing.threshold,
  }
  const nextSettings: AiFilterSettings = {
    ...latest,
    topics: latest.topics.map((t) => (t.id === existing.id ? updatedTopic : t)),
  }
  await deps.saveAiSettings(nextSettings)
  await deps.notifyChange('ai')
  return {
    mode: 'update',
    topic: updatedTopic,
    nextSettings,
    rollback: {
      kind: 'updated',
      beforeTopic,
    },
  }
}

export async function rollbackAiTopicCard(
  snapshot: AiTopicRollbackSnapshot,
  deps: AiTopicStoreDeps = defaultAiTopicStoreDeps,
): Promise<AiFilterSettings> {
  const latest = await deps.getAiSettings()
  const nextSettings: AiFilterSettings =
    snapshot.kind === 'created'
      ? {
          ...latest,
          topics: latest.topics.filter((t) => t.id !== snapshot.topicId),
        }
      : {
          ...latest,
          topics: latest.topics.map((t) => (t.id === snapshot.beforeTopic.id ? cloneTopic(snapshot.beforeTopic) : t)),
        }
  await deps.saveAiSettings(nextSettings)
  await deps.notifyChange('ai')
  return nextSettings
}

/** Compact summary helper used by Ask AI tool `list_rules` */
export function summarizeRuleForAgent(rule: FilterRule) {
  return {
    id: rule.id,
    platform: rule.platform,
    name: rule.name,
    ...(rule.description ? { description: rule.description } : {}),
    action: rule.action,
    ...(rule.condition ? { condition: rule.condition } : {}),
    enabled: rule.enabled,
    matchedCount: rule.stats?.matched ?? 0,
    sourceType: rule.source?.type ?? 'local',
    editable: rule.source?.type !== 'subscribed',
    ...(rule.screenNameCount ? { screenNameCount: rule.screenNameCount } : {}),
  }
}

/** Compact summary helper used by Ask AI tool `list_ai_topics` */
export function summarizeAiTopicForAgent(topic: AiTopicConfig) {
  return {
    id: topic.id,
    isBuiltin: Boolean(topic.presetId),
    name: topic.name,
    description: topic.description,
    prompt: topic.prompt,
    ...(topic.criteria ? { criteria: topic.criteria } : {}),
    threshold: topic.threshold,
    enabled: topic.enabled,
    matchedCount: topic.matched ?? 0,
    negativeExamplesCount: topic.negativeExamples?.length ?? 0,
  }
}
