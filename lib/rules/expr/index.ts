import { parse as _parse } from './parser'
import { print } from './printer'

export { _parse as parse }
export {
  evaluate,
  evaluateFeedItem,
  compileTweetExpr,
  compileFeedItemExpr,
  getRuleFields,
  UnresolvedFieldError,
  TWEET_VARIABLE_NAMES,
  FEED_ITEM_VARIABLE_NAMES,
  STATIC_FUNCTION_NAMES,
  type EvalContext,
  type CompiledEvaluator,
} from './evaluator'
export type { Expr } from './types'

/** Try to parse an expression, returning an error message or null if valid */
export function validate(input: string): string | null {
  try {
    _parse(input)
    return null
  } catch (e) {
    return (e as Error).message
  }
}

/**
 * Format an expression by parsing it and reprinting the AST in a canonical
 * JS-like style. Invalid or partial input is returned unchanged so that
 * live-typing in the UI doesn't wipe the user's text.
 */
export function formatExpr(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return trimmed
  try {
    return print(_parse(trimmed))
  } catch {
    return trimmed
  }
}
