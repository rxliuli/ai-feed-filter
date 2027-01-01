import type { TweetData } from '@/lib/extract/types'
import type { FeedItem } from '@/lib/sites/types'
import type { FilterRule } from './types'
import {
  parse,
  evaluate,
  evaluateFeedItem,
  compileTweetExpr,
  compileFeedItemExpr,
  UnresolvedFieldError,
  type EvalContext,
  type CompiledEvaluator,
} from './expr'
import type { Expr } from './expr'
import { ScreenNameHashSet } from './screen-name-index'

const DEFAULT_EVAL_CONTEXT: EvalContext = { lists: new Map() }

/** Cache parsed ASTs to avoid re-parsing the same expression */
const astCache = new Map<string, Expr>()

function parseExpr(input: string): Expr {
  let ast = astCache.get(input)
  if (!ast) {
    ast = parse(input)
    astCache.set(input, ast)
  }
  return ast
}

/** Evaluate a condition expression string against tweet data */
export function evaluateCondition(condition: string, tweet: TweetData, context?: EvalContext): boolean {
  try {
    const ast = parseExpr(condition)
    return !!evaluate(ast, tweet, context)
  } catch (e) {
    if (e instanceof UnresolvedFieldError) return false
    console.warn(`[Twitter Filter] Rule evaluation error: ${(e as Error).message}`, { condition })
    return false
  }
}

/** A compiled rule with pre-built screenName lookup and pre-compiled expression evaluators */
export interface CompiledRule {
  rule: FilterRule
  screenNameSet?: Set<string>
  screenNameIndex?: ScreenNameHashSet
  tweetEvaluator?: CompiledEvaluator<Omit<TweetData, 'element'>>
  itemEvaluator?: CompiledEvaluator<Omit<FeedItem, 'element'>>
}

const ACTION_PRIORITY: Record<string, number> = { block: 0, hide: 1, mark: 2 }

/** Pre-compile rules: build Sets/HashSets and compiled closures, sorted by action severity (block > hide > mark) */
export function compileRules(rules: FilterRule[]): CompiledRule[] {
  return rules
    .map((rule) => {
      let tweetEvaluator: CompiledEvaluator<Omit<TweetData, 'element'>> | undefined
      let itemEvaluator: CompiledEvaluator<Omit<FeedItem, 'element'>> | undefined
      if (rule.enabled && rule.condition) {
        try {
          const ast = parseExpr(rule.condition)
          if (rule.platform === 'x') {
            tweetEvaluator = compileTweetExpr(ast)
          } else {
            itemEvaluator = compileFeedItemExpr(ast)
          }
        } catch {
          // Invalid syntax — defer warning to evaluation time for backward-compatible error behavior
        }
      }
      return {
        rule,
        screenNameSet: rule.screenNames?.length ? new Set(rule.screenNames) : undefined,
        screenNameIndex: rule.screenNameIndex ? new ScreenNameHashSet(rule.screenNameIndex) : undefined,
        tweetEvaluator,
        itemEvaluator,
      }
    })
    .sort((a, b) => (ACTION_PRIORITY[a.rule.action] ?? 99) - (ACTION_PRIORITY[b.rule.action] ?? 99))
}

/** Find the first matching enabled compiled rule, or null. */
export function matchCompiledRules(
  compiled: CompiledRule[],
  tweet: TweetData,
  context?: EvalContext,
): FilterRule | null {
  const lowerUsername = tweet.username ? tweet.username.toLowerCase() : ''
  const ctx = context ?? DEFAULT_EVAL_CONTEXT
  for (let i = 0; i < compiled.length; i++) {
    const entry = compiled[i]!
    const { rule, screenNameSet, screenNameIndex, tweetEvaluator } = entry
    if (!rule.enabled) continue

    // Check screenNames match (case-insensitive — names stored lowercase)
    if (lowerUsername) {
      if (screenNameSet && screenNameSet.has(lowerUsername)) {
        return rule
      }
      if (screenNameIndex && screenNameIndex.has(lowerUsername)) {
        return rule
      }
    }

    // Check condition match via pre-compiled closure
    if (tweetEvaluator) {
      try {
        if (tweetEvaluator(tweet, ctx)) return rule
      } catch (e) {
        if (!(e instanceof UnresolvedFieldError)) {
          console.warn(`[Twitter Filter] Rule evaluation error: ${(e as Error).message}`, {
            condition: rule.condition,
          })
        }
      }
    } else if (rule.condition && evaluateCondition(rule.condition, tweet, context)) {
      return rule
    }
  }
  return null
}

/** Find the first matching enabled rule, or null. */
export function matchRules(rules: FilterRule[], tweet: TweetData, context?: EvalContext): FilterRule | null {
  return matchCompiledRules(compileRules(rules), tweet, context)
}

/** Evaluate a condition expression string against a generic FeedItem */
export function evaluateFeedItemCondition(
  condition: string,
  item: Omit<FeedItem, 'element'>,
  context?: EvalContext,
): boolean {
  try {
    const ast = parseExpr(condition)
    return !!evaluateFeedItem(ast, item, context)
  } catch (e) {
    if (e instanceof UnresolvedFieldError) return false
    console.warn(`[Twitter Filter] Rule evaluation error: ${(e as Error).message}`, { condition })
    return false
  }
}

/** Find the first matching enabled compiled rule for a generic FeedItem, or null. */
export function matchCompiledRulesForItem(
  compiled: CompiledRule[],
  item: Omit<FeedItem, 'element'>,
  context?: EvalContext,
): FilterRule | null {
  const handle = item.author.handle ? item.author.handle.toLowerCase() : ''
  const ctx = context ?? DEFAULT_EVAL_CONTEXT
  for (let i = 0; i < compiled.length; i++) {
    const entry = compiled[i]!
    const { rule, screenNameSet, screenNameIndex, itemEvaluator } = entry
    if (!rule.enabled) continue
    if (rule.platform !== item.platform) continue

    if (handle) {
      if (screenNameSet && screenNameSet.has(handle)) {
        return rule
      }
      if (screenNameIndex && screenNameIndex.has(handle)) {
        return rule
      }
    }

    if (itemEvaluator) {
      try {
        if (itemEvaluator(item, ctx)) return rule
      } catch (e) {
        if (!(e instanceof UnresolvedFieldError)) {
          console.warn(`[Twitter Filter] Rule evaluation error: ${(e as Error).message}`, {
            condition: rule.condition,
          })
        }
      }
    } else if (rule.condition && evaluateFeedItemCondition(rule.condition, item, context)) {
      return rule
    }
  }
  return null
}
