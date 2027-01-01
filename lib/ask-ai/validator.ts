import {
  FEED_ITEM_VARIABLE_NAMES,
  parse,
  STATIC_FUNCTION_NAMES,
  TWEET_VARIABLE_NAMES,
  type Expr,
} from '@/lib/rules/expr'
import type { FilterAction } from '@/lib/rules/types'
import { PLATFORM_META, type ActivePlatformId } from '@/lib/sites/types'

const X_FIELDS = new Set<string>(TWEET_VARIABLE_NAMES)
const FEED_ITEM_FIELDS = new Set<string>(FEED_ITEM_VARIABLE_NAMES)
const ALLOWED_FUNCTIONS = new Set<string>(STATIC_FUNCTION_NAMES)
const SIGNAL_FIELDS = new Set<string>([
  'user.based_in',
  'user.based_in_granularity',
  'user.likely_proxy',
  'user.connected_region',
  'user.connected_platform',
])

function collectAstRefs(expr: Expr, variables: Set<string>, functions: Set<string>): void {
  switch (expr.type) {
    case 'variable':
      variables.add(expr.path.join('.'))
      break
    case 'call':
      functions.add(expr.name)
      for (const arg of expr.args) {
        collectAstRefs(arg, variables, functions)
      }
      break
    case 'unary':
      collectAstRefs(expr.operand, variables, functions)
      break
    case 'binary':
      collectAstRefs(expr.left, variables, functions)
      collectAstRefs(expr.right, variables, functions)
      break
    case 'number':
    case 'string':
    case 'boolean':
    case 'null':
      break
  }
}

export interface RuleValidationResult {
  valid: boolean
  errors: string[]
  fields: string[]
}

/**
 * Static AST + platform field whitelist validation for rule conditions.
 * Ensures syntax validity, rejects cross-platform field misuse (e.g. tweet.* on Reddit),
 * rejects unknown functions, and enforces action restrictions.
 */
export function validateRuleDraft(
  platform: ActivePlatformId,
  condition: string,
  action: FilterAction = 'mark',
): RuleValidationResult {
  const trimmed = condition.trim()
  if (!trimmed) {
    return { valid: false, errors: ['Condition expression cannot be empty.'], fields: [] }
  }

  let ast: Expr
  try {
    ast = parse(trimmed)
  } catch (err) {
    return {
      valid: false,
      errors: [`Syntax error: ${err instanceof Error ? err.message : String(err)}`],
      fields: [],
    }
  }

  const variables = new Set<string>()
  const functions = new Set<string>()
  collectAstRefs(ast, variables, functions)

  const errors: string[] = []
  const allowedFields = platform === 'x' ? X_FIELDS : FEED_ITEM_FIELDS

  for (const field of variables) {
    if (!allowedFields.has(field)) {
      const hint =
        platform === 'x'
          ? 'Use tweet.* or user.* fields for X.'
          : `Use post.*, author.*, or item.* fields for ${PLATFORM_META[platform].name}.`
      errors.push(`Unknown field "${field}" for ${PLATFORM_META[platform].name}. ${hint}`)
    }
  }

  for (const fn of functions) {
    if (!ALLOWED_FUNCTIONS.has(fn)) {
      errors.push(`Unknown function "${fn}()". Allowed functions: ${STATIC_FUNCTION_NAMES.join(', ')}.`)
    }
  }

  if (action === 'block' && !PLATFORM_META[platform].supportsBlock) {
    errors.push(`Action "block" is not supported on ${PLATFORM_META[platform].name}. Use "mark" or "hide".`)
  }

  if (action === 'block') {
    for (const field of variables) {
      if (SIGNAL_FIELDS.has(field)) {
        errors.push(`Action "block" cannot be used with location signal field "${field}". Use "hide" or "mark".`)
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    fields: Array.from(variables),
  }
}
