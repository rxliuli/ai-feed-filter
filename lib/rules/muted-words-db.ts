import {
  addCustomRule,
  deleteCustomRule,
  getCustomRule,
  getMergedRules,
  setRuleConfig,
  updateCustomRule,
} from '@/lib/db'
import type { ActivePlatformId } from '@/lib/sites/types'
import {
  allocateMutedWordsRuleId,
  appendMutedWordToCondition,
  findTargetMutedWordsRule,
  getMutedWordField,
  hasMutedWordInCondition,
  isLocalRule,
  MAX_MUTED_WORD_LENGTH,
  MUTED_WORDS_RULE_DESCRIPTION,
  MUTED_WORDS_RULE_NAME,
  normalizeMutedWord,
  removeMutedWordFromCondition,
} from './muted-words'
import type { FilterAction } from './types'

export interface RestorableRuleMeta {
  name: string
  description?: string
  action: FilterAction
}

export type AddMutedWordResult =
  | {
      status: 'added'
      platform: ActivePlatformId
      ruleId: string
      ruleName: string
      word: string
      createdRule: boolean
      reEnabledRule: boolean
    }
  | {
      status: 'duplicate'
      platform: ActivePlatformId
      ruleId: string
      ruleName: string
      word: string
      reEnabledRule: boolean
    }
  | {
      status: 'invalid'
      reason: 'empty' | 'too_long' | 'invalid_existing_condition'
      message: string
    }

export type ToggleMutedWordResult =
  | AddMutedWordResult
  | {
      status: 'removed'
      platform: ActivePlatformId
      ruleId: string
      ruleName: string
      word: string
      deletedRule: boolean
      restorableRule?: RestorableRuleMeta
    }

export type UndoMutedWordInput =
  | {
      kind?: 'unmute'
      platform: ActivePlatformId
      ruleId: string
      word: string
      restoreDisabled?: boolean
    }
  | {
      kind: 'remute'
      platform: ActivePlatformId
      ruleId: string
      word: string
      restoreRule?: RestorableRuleMeta
    }

export interface UndoMutedWordResult {
  undone: boolean
  deletedRule: boolean
}

/** Serialize read-modify-write mutations so rapid clicks never clobber each other */
let mutationQueue: Promise<unknown> = Promise.resolve()

function withMutedWordLock<T>(task: () => Promise<T>): Promise<T> {
  const next = mutationQueue.then(task, task)
  mutationQueue = next.catch(() => {})
  return next
}

/**
 * Check whether the selected text is currently actively muted in the platform's local Muted Words rule.
 * Returns false if the rule does not exist or is disabled.
 */
export async function isWordMuted(platform: ActivePlatformId, rawSelection: string): Promise<boolean> {
  const normalized = normalizeMutedWord(rawSelection)
  if (!normalized.ok) return false

  const rules = await getMergedRules()
  const existing = findTargetMutedWordsRule(rules, platform)
  if (!existing || !existing.enabled) return false

  return hasMutedWordInCondition(existing.condition, getMutedWordField(platform), normalized.word)
}

async function addMutedWordUnlocked(platform: ActivePlatformId, rawSelection: string): Promise<AddMutedWordResult> {
  const normalized = normalizeMutedWord(rawSelection)
  if (!normalized.ok) {
    return {
      status: 'invalid',
      reason: normalized.reason,
      message:
        normalized.reason === 'too_long'
          ? `Selected text is too long (max ${MAX_MUTED_WORD_LENGTH} characters)`
          : 'Select some text to mute',
    }
  }

  const { word } = normalized
  const field = getMutedWordField(platform)
  const rules = await getMergedRules()
  const existing = findTargetMutedWordsRule(rules, platform)

  if (!existing) {
    const ruleId = allocateMutedWordsRuleId(rules, platform)
    const built = appendMutedWordToCondition(undefined, field, word)
    if (!built.ok) {
      return {
        status: 'invalid',
        reason: built.reason,
        message: `Couldn't create "${MUTED_WORDS_RULE_NAME}" rule`,
      }
    }
    await addCustomRule(
      {
        id: ruleId,
        platform,
        name: MUTED_WORDS_RULE_NAME,
        description: MUTED_WORDS_RULE_DESCRIPTION,
        condition: built.condition,
        action: 'mark',
        source: { type: 'local' },
      },
      { enabled: true },
    )
    return {
      status: 'added',
      platform,
      ruleId,
      ruleName: MUTED_WORDS_RULE_NAME,
      word,
      createdRule: true,
      reEnabledRule: false,
    }
  }

  const updated = appendMutedWordToCondition(existing.condition, field, word)
  if (!updated.ok) {
    return {
      status: 'invalid',
      reason: 'invalid_existing_condition',
      message: `Couldn't update "${existing.name}": rule condition has invalid syntax`,
    }
  }

  const reEnabledRule = !existing.enabled
  if (!updated.added) {
    if (reEnabledRule) {
      await setRuleConfig(existing.id, { enabled: true })
    }
    return {
      status: 'duplicate',
      platform,
      ruleId: existing.id,
      ruleName: existing.name,
      word,
      reEnabledRule,
    }
  }

  const rawRule = await getCustomRule(existing.id)
  if (!rawRule) {
    await addCustomRule(
      {
        id: existing.id,
        platform,
        name: existing.name,
        description: existing.description,
        condition: updated.condition,
        action: existing.defaultAction,
        source: existing.source ?? { type: 'local' },
      },
      { enabled: true, ...(existing.actionOverride ? { actionOverride: existing.actionOverride } : {}) },
    )
  } else {
    await updateCustomRule({
      ...rawRule,
      condition: updated.condition,
    })
    if (reEnabledRule) {
      await setRuleConfig(existing.id, { enabled: true })
    }
  }

  return {
    status: 'added',
    platform,
    ruleId: existing.id,
    ruleName: existing.name,
    word,
    createdRule: false,
    reEnabledRule,
  }
}

/**
 * Add a selected word to the platform's local Muted Words rule, creating the rule
 * (default action: `mark` / collapse) if it does not yet exist.
 */
export function addMutedWord(platform: ActivePlatformId, rawSelection: string): Promise<AddMutedWordResult> {
  return withMutedWordLock(() => addMutedWordUnlocked(platform, rawSelection))
}

/**
 * Toggle a selected word in the platform's local Muted Words rule:
 * - If actively muted (rule exists, is enabled, and contains the word), removes it (deleting the rule if empty).
 * - Otherwise adds the word (auto-creating or re-enabling the rule).
 */
export function toggleMutedWord(platform: ActivePlatformId, rawSelection: string): Promise<ToggleMutedWordResult> {
  return withMutedWordLock(async () => {
    const normalized = normalizeMutedWord(rawSelection)
    if (!normalized.ok) {
      return {
        status: 'invalid',
        reason: normalized.reason,
        message:
          normalized.reason === 'too_long'
            ? `Selected text is too long (max ${MAX_MUTED_WORD_LENGTH} characters)`
            : 'Select some text to mute',
      }
    }

    const { word } = normalized
    const field = getMutedWordField(platform)
    const rules = await getMergedRules()
    const existing = findTargetMutedWordsRule(rules, platform)

    if (existing && existing.enabled && hasMutedWordInCondition(existing.condition, field, word)) {
      const rawRule = await getCustomRule(existing.id)
      if (rawRule && isLocalRule(rawRule)) {
        const removed = removeMutedWordFromCondition(rawRule.condition, field, word)
        if (!removed.ok) {
          return {
            status: 'invalid',
            reason: 'invalid_existing_condition',
            message: `Couldn't update "${rawRule.name}": rule condition has invalid syntax`,
          }
        }
        if (removed.removed) {
          const hasScreenNames = (rawRule.screenNameCount ?? 0) > 0
          if (!removed.condition && !hasScreenNames) {
            await deleteCustomRule(rawRule.id)
            return {
              status: 'removed',
              platform,
              ruleId: rawRule.id,
              ruleName: rawRule.name,
              word,
              deletedRule: true,
              restorableRule: {
                name: rawRule.name,
                description: rawRule.description,
                action: rawRule.action,
              },
            }
          }
          await updateCustomRule({
            ...rawRule,
            condition: removed.condition,
          })
          return {
            status: 'removed',
            platform,
            ruleId: rawRule.id,
            ruleName: rawRule.name,
            word,
            deletedRule: false,
          }
        }
      }
    }

    return addMutedWordUnlocked(platform, word)
  })
}

/**
 * Undo a previous mute or unmute action on a local Muted Words rule.
 * - `kind: 'unmute'` (default): removes the word and deletes the rule if empty.
 * - `kind: 'remute'`: re-adds the removed word, recreating the rule with saved metadata if needed.
 */
export function undoMutedWord(input: UndoMutedWordInput): Promise<UndoMutedWordResult> {
  return withMutedWordLock(async () => {
    const field = getMutedWordField(input.platform)

    if (input.kind === 'remute') {
      const rawRule = await getCustomRule(input.ruleId)
      if (rawRule) {
        if (!isLocalRule(rawRule)) {
          return { undone: false, deletedRule: false }
        }
        const appended = appendMutedWordToCondition(rawRule.condition, field, input.word)
        if (!appended.ok || !appended.added) {
          return { undone: false, deletedRule: false }
        }
        await updateCustomRule({
          ...rawRule,
          condition: appended.condition,
        })
        await setRuleConfig(rawRule.id, { enabled: true })
        return { undone: true, deletedRule: false }
      }

      const built = appendMutedWordToCondition(undefined, field, input.word)
      if (!built.ok) {
        return { undone: false, deletedRule: false }
      }
      await addCustomRule(
        {
          id: input.ruleId,
          platform: input.platform,
          name: input.restoreRule?.name ?? MUTED_WORDS_RULE_NAME,
          description: input.restoreRule?.description ?? MUTED_WORDS_RULE_DESCRIPTION,
          condition: built.condition,
          action: input.restoreRule?.action ?? 'mark',
          source: { type: 'local' },
        },
        { enabled: true },
      )
      return { undone: true, deletedRule: false }
    }

    const rawRule = await getCustomRule(input.ruleId)
    if (!rawRule || !isLocalRule(rawRule)) {
      return { undone: false, deletedRule: false }
    }

    const removed = removeMutedWordFromCondition(rawRule.condition, field, input.word)
    if (!removed.ok || !removed.removed) {
      return { undone: false, deletedRule: false }
    }

    const hasScreenNames = (rawRule.screenNameCount ?? 0) > 0
    if (!removed.condition && !hasScreenNames) {
      await deleteCustomRule(rawRule.id)
      return { undone: true, deletedRule: true }
    }

    await updateCustomRule({
      ...rawRule,
      condition: removed.condition,
    })
    if (input.restoreDisabled) {
      await setRuleConfig(rawRule.id, { enabled: false })
    }
    return { undone: true, deletedRule: false }
  })
}
