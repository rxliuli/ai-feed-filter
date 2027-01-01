import { ulid } from 'ulid'
import type { ActivePlatformId } from '@/lib/sites/types'
import { parse, type Expr } from './expr'
import { print } from './expr/printer'
import type { CustomRule, FilterRule } from './types'

export const MAX_MUTED_WORD_LENGTH = 100
export const MUTED_WORDS_RULE_NAME = 'Muted Words'
export const MUTED_WORDS_RULE_DESCRIPTION = 'Words muted from the right-click context menu'

const VARIATION_SELECTOR_RE = /\uFE0F/g

export function getMutedWordsRuleId(platform: ActivePlatformId): string {
  return `muted-words:${platform}`
}

export function getMutedWordField(platform: ActivePlatformId): string {
  return platform === 'x' ? 'tweet.text' : 'item.text'
}

export function isLocalRule(rule: Pick<CustomRule, 'source'>): boolean {
  return !rule.source || rule.source.type === 'local'
}

/** Normalize a word key using the exact same rules as `contains` in the expression evaluator */
export function normalizeMutedWordKey(word: string): string {
  return word.replace(VARIATION_SELECTOR_RE, '').toLowerCase()
}

export type NormalizeMutedWordResult = { ok: true; word: string } | { ok: false; reason: 'empty' | 'too_long' }

/** Clean up browser selection text (collapse whitespace/newlines, trim, and enforce length bounds) */
export function normalizeMutedWord(raw: string): NormalizeMutedWordResult {
  const word = raw.replace(/\s+/g, ' ').trim()
  if (!word) {
    return { ok: false, reason: 'empty' }
  }
  if (word.length > MAX_MUTED_WORD_LENGTH) {
    return { ok: false, reason: 'too_long' }
  }
  return { ok: true, word }
}

/**
 * Find the target local muted-words rule for a platform.
 * Prefers the canonical deterministic ID (`muted-words:<platform>`), falling back to
 * a local `muted-words:<platform>:<ulid>` rule if the canonical rule was published/subscribed.
 */
export function findTargetMutedWordsRule(rules: FilterRule[], platform: ActivePlatformId): FilterRule | undefined {
  const baseId = getMutedWordsRuleId(platform)
  const primary = rules.find((r) => r.id === baseId && r.platform === platform && isLocalRule(r))
  if (primary) return primary
  const prefix = `${baseId}:`
  return rules.find((r) => r.id.startsWith(prefix) && r.platform === platform && isLocalRule(r))
}

/** Allocate an unused ID for a newly created local muted-words rule */
export function allocateMutedWordsRuleId(rules: Pick<FilterRule, 'id'>[], platform: ActivePlatformId): string {
  const baseId = getMutedWordsRuleId(platform)
  if (!rules.some((r) => r.id === baseId)) {
    return baseId
  }
  return `${baseId}:${ulid()}`
}

function makeContainsExpr(field: string, word: string): Expr {
  return {
    type: 'binary',
    op: 'contains',
    left: { type: 'variable', path: field.split('.') },
    right: { type: 'string', value: word },
  }
}

function collectOrBranches(expr: Expr): Expr[] {
  if (expr.type === 'binary' && expr.op === '||') {
    return [...collectOrBranches(expr.left), ...collectOrBranches(expr.right)]
  }
  return [expr]
}

function foldOrBranches(branches: Expr[]): Expr {
  return branches.reduce((left, right) => ({
    type: 'binary',
    op: '||',
    left,
    right,
  }))
}

function getContainsBranchWord(expr: Expr, field: string): string | null {
  if (
    expr.type === 'binary' &&
    expr.op === 'contains' &&
    expr.left.type === 'variable' &&
    expr.left.path.join('.') === field &&
    expr.right.type === 'string'
  ) {
    return expr.right.value
  }
  return null
}

/** Check whether `<field> contains "<word>"` already exists as a top-level `||` branch */
export function hasMutedWordInCondition(existingCondition: string | undefined, field: string, word: string): boolean {
  if (!existingCondition?.trim()) return false
  let ast: Expr
  try {
    ast = parse(existingCondition)
  } catch {
    return false
  }
  const targetKey = normalizeMutedWordKey(word)
  return collectOrBranches(ast).some((branch) => {
    const branchWord = getContainsBranchWord(branch, field)
    return branchWord !== null && normalizeMutedWordKey(branchWord) === targetKey
  })
}

export type AppendMutedWordConditionResult =
  | { ok: true; condition: string; added: boolean }
  | { ok: false; reason: 'invalid_existing_condition'; error: string }

/**
 * Append `<field> contains "<word>"` to an existing condition expression via AST.
 * Deduplicates case-insensitively across top-level `||` branches and preserves operator precedence.
 */
export function appendMutedWordToCondition(
  existingCondition: string | undefined,
  field: string,
  word: string,
): AppendMutedWordConditionResult {
  const newBranch = makeContainsExpr(field, word)
  if (!existingCondition?.trim()) {
    return { ok: true, condition: print(newBranch), added: true }
  }

  let ast: Expr
  try {
    ast = parse(existingCondition)
  } catch (err) {
    return {
      ok: false,
      reason: 'invalid_existing_condition',
      error: err instanceof Error ? err.message : String(err),
    }
  }

  const targetKey = normalizeMutedWordKey(word)
  const branches = collectOrBranches(ast)
  for (const branch of branches) {
    const branchWord = getContainsBranchWord(branch, field)
    if (branchWord !== null && normalizeMutedWordKey(branchWord) === targetKey) {
      return { ok: true, condition: existingCondition, added: false }
    }
  }

  const combined: Expr = {
    type: 'binary',
    op: '||',
    left: ast,
    right: newBranch,
  }
  return { ok: true, condition: print(combined), added: true }
}

export type RemoveMutedWordConditionResult =
  | { ok: true; condition: string | undefined; removed: boolean }
  | { ok: false; reason: 'invalid_existing_condition'; error: string }

/**
 * Remove matching `<field> contains "<word>"` branches from top-level `||` chain via AST.
 * Returns `condition: undefined` if removing the word empties the expression.
 */
export function removeMutedWordFromCondition(
  existingCondition: string | undefined,
  field: string,
  word: string,
): RemoveMutedWordConditionResult {
  if (!existingCondition?.trim()) {
    return { ok: true, condition: undefined, removed: false }
  }

  let ast: Expr
  try {
    ast = parse(existingCondition)
  } catch (err) {
    return {
      ok: false,
      reason: 'invalid_existing_condition',
      error: err instanceof Error ? err.message : String(err),
    }
  }

  const targetKey = normalizeMutedWordKey(word)
  const branches = collectOrBranches(ast)
  const kept = branches.filter((branch) => {
    const branchWord = getContainsBranchWord(branch, field)
    return branchWord === null || normalizeMutedWordKey(branchWord) !== targetKey
  })

  if (kept.length === branches.length) {
    return { ok: true, condition: existingCondition, removed: false }
  }
  if (kept.length === 0) {
    return { ok: true, condition: undefined, removed: true }
  }
  return { ok: true, condition: print(foldOrBranches(kept)), removed: true }
}
