import type { TweetData } from '@/lib/extract/types'
import type { FeedItem } from '@/lib/sites/types'
import type { Expr } from './types'

export class UnresolvedFieldError extends Error {
  constructor(field: string) {
    super(`Unresolved: ${field}`)
    this.name = 'UnresolvedFieldError'
  }
}

export interface EvalContext {
  lists: Map<string, Set<string>>
}

const DEFAULT_CONTEXT: EvalContext = { lists: new Map() }
const VARIATION_SELECTOR_RE = /\uFE0F/g
const MAX_REGEX_CACHE_ENTRIES = 512
const regexCache = new Map<string, RegExp | null>()

function getCachedRegex(pattern: string): RegExp | null {
  if (regexCache.has(pattern)) {
    return regexCache.get(pattern)!
  }
  let compiled: RegExp | null
  try {
    compiled = new RegExp(pattern, 'u')
  } catch {
    compiled = null
  }
  if (regexCache.size >= MAX_REGEX_CACHE_ENTRIES) {
    const oldest = regexCache.keys().next().value
    if (oldest !== undefined) regexCache.delete(oldest)
  }
  regexCache.set(pattern, compiled)
  return compiled
}

function normalizeForContains(s: string): string {
  return s.indexOf('\uFE0F') === -1 ? s.toLowerCase() : s.replace(VARIATION_SELECTOR_RE, '').toLowerCase()
}

/** Map expression variable paths to TweetData field accessors */
const VARIABLE_MAP: Record<string, (t: Omit<TweetData, 'element'>) => unknown> = {
  'user.id': (t) => t.userId ?? null,
  'user.name': (t) => t.displayName,
  'user.screen_name': (t) => t.username,
  'user.description': (t) => t.bio ?? null,
  'user.location': (t) => t.location ?? null,
  'user.url': (t) => t.userUrl ?? null,
  'user.default_profile': (t) => t.defaultProfile ?? false,
  'user.default_profile_image': (t) => t.defaultProfileImage ?? false,
  'user.avatar': (t) => t.avatarUrl,
  'user.blue_verified': (t) => t.isBlueVerified,
  'user.verified': (t) => t.isVerified,
  'user.verified_type': (t) => t.verifiedType ?? null,
  'user.followers': (t) => t.followerCount ?? null,
  'user.following': (t) => t.followingCount ?? null,
  'user.statuses_count': (t) => t.statusesCount ?? null,
  'user.created_at': (t) => t.accountCreatedAt ?? null,
  'user.protected': (t) => t.isProtected ?? false,
  'user.is_following': (t) => t.isFollowing ?? false,
  'user.followed_by': (t) => t.isFollowedBy ?? false,
  'user.blocking': (t) => t.isBlocking ?? false,
  'user.blocked_by': (t) => t.isBlockedBy ?? false,
  'user.muting': (t) => t.isMuting ?? false,

  // Community signal cache fields. `undefined`
  // means this account's signal was never resolved at all (rate limit exhausted, no
  // quorum yet, etc.) — these getters throw, which bubbles through evaluate() and is
  // caught by evaluateCondition's existing `catch { return false }` in engine.ts, so the
  // whole rule is treated as not matching for this pass. `null`, by contrast, IS a
  // legitimate resolved value for every one of these fields — confirmed against 35+ real
  // accounts, e.g. political/diplomatic/major-org accounts (heads of state, the UN, WHO)
  // consistently resolve successfully with no based_in at all, and a bare "Web" source
  // has no region. A `null` participates in `==`/`!=` like any other nullable field (e.g.
  // user.location) and does NOT throw — only `undefined` (this account's signal was
  // never populated at all) does. Deliberately NOT collapsed to `null` for "unresolved"
  // too: `==`/`!=` use plain JS (in)equality with no null-awareness, so a `null` used for
  // BOTH "unresolved" and "resolved-but-empty" would make `user.based_in != "XX"`
  // evaluate `true` for accounts still waiting on resolution — exactly backwards from the
  // intended fail-safe default. The two meanings need two different representations.
  'user.based_in': (t) => {
    if (t.basedIn === undefined) throw new UnresolvedFieldError('user.based_in')
    return t.basedIn
  },
  'user.based_in_granularity': (t) => {
    if (t.basedInGranularity === undefined) throw new UnresolvedFieldError('user.based_in_granularity')
    return t.basedInGranularity
  },
  'user.likely_proxy': (t) => {
    if (t.likelyProxy === undefined) throw new UnresolvedFieldError('user.likely_proxy')
    return t.likelyProxy
  },
  'user.connected_region': (t) => {
    if (t.connectedRegion === undefined) throw new UnresolvedFieldError('user.connected_region')
    return t.connectedRegion
  },
  'user.connected_platform': (t) => {
    if (t.connectedPlatform === undefined) throw new UnresolvedFieldError('user.connected_platform')
    return t.connectedPlatform
  },

  'tweet.text': (t) => t.text,
  'tweet.id': (t) => t.tweetId,
  'tweet.is_reply': (t) => t.isReply,
  'tweet.has_links': (t) => t.hasLinks,
  'tweet.has_media': (t) => t.hasMedia,
  'tweet.lang': (t) => t.lang ?? null,
  'tweet.is_promoted': (t) => t.isPromoted ?? false,
}

/** Built-in functions (context-independent) */
const STATIC_FUNCTIONS: Record<string, (...args: unknown[]) => unknown> = {
  is_null: (val) => val === null || val === undefined,
  len: (val) => (typeof val === 'string' ? val.length : 0),
  days_since: (val) => {
    if (typeof val !== 'string') return Infinity
    const d = new Date(val)
    if (isNaN(d.getTime())) return Infinity
    return (Date.now() - d.getTime()) / (1000 * 60 * 60 * 24)
  },
  lower: (val) => (typeof val === 'string' ? val.toLowerCase() : ''),
}

/** Evaluate in_list(value, listName) without cloning STATIC_FUNCTIONS on every call */
function evalInList(context: EvalContext, value: unknown, listName: unknown): boolean {
  if (typeof listName !== 'string') return false
  const set = context.lists.get(listName)
  if (!set) {
    console.warn(
      `[Twitter Filter] in_list: list "${listName}" not found. Available: [${[...context.lists.keys()].join(', ')}]`,
    )
    return false
  }
  if (value === null || value === undefined) return false
  return set.has(String(value).toLowerCase())
}

/**
 * Build the rule-field view of a tweet — every field a rule expression can
 * reference (`user.verified`, `tweet.text`, ...), keyed exactly as documented
 * in the rule reference. Uses VARIABLE_MAP as the single source of truth so the
 * debug output can never drift from what rules actually see. Community signal
 * fields whose getter throws (unresolved — async hydration still pending) are
 * omitted entirely: the rule engine skips the whole rule for such tweets, and
 * in the debug view the absent key already distinguishes "not resolved yet"
 * from a resolved-but-empty field (which shows as an explicit `null`).
 */
export function getRuleFields(tweet: Omit<TweetData, 'element'>): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  for (const [key, getter] of Object.entries(VARIABLE_MAP)) {
    try {
      fields[key] = getter(tweet)
    } catch {
      // Unresolved community signal field — omit rather than invent a fake value.
    }
  }
  return fields
}

/** Map expression variable paths to generic FeedItem accessors (HN, Reddit, etc.) */
const FEED_ITEM_VARIABLE_MAP: Record<string, (item: Omit<FeedItem, 'element'>) => unknown> = {
  'item.id': (i) => i.id,
  'item.platform': (i) => i.platform,
  'item.kind': (i) => i.kind,
  'item.title': (i) => i.title ?? '',
  'item.text': (i) =>
    i.title && i.text && !i.text.startsWith(i.title) ? `${i.title}\n${i.text}` : i.text || i.title || '',
  'item.url': (i) => i.url ?? null,
  'item.domain': (i) => i.domain ?? null,
  'item.community': (i) => i.community ?? null,
  'item.score': (i) => i.score ?? null,
  'item.lang': (i) => i.lang ?? null,
  'item.is_promoted': (i) => i.isPromoted ?? false,

  // Intuitive aliases for post-centric platforms (HN, Reddit, YouTube, Bluesky)
  'post.id': (i) => i.id,
  'post.kind': (i) => i.kind,
  'post.title': (i) => i.title ?? '',
  'post.text': (i) => i.text,
  'post.url': (i) => i.url ?? null,
  'post.domain': (i) => i.domain ?? null,
  'post.community': (i) => i.community ?? null,
  'post.subreddit': (i) => i.community ?? null,
  'post.score': (i) => i.score ?? null,
  'post.points': (i) => i.score ?? null,
  'post.lang': (i) => i.lang ?? null,
  'post.is_promoted': (i) => i.isPromoted ?? false,

  'author.handle': (i) => i.author.handle,
  'author.name': (i) => i.author.name ?? i.author.handle,
  'author.verified': (i) => i.author.verified ?? false,
  'user.screen_name': (i) => i.author.handle,
  'user.name': (i) => i.author.name ?? i.author.handle,
}

export type CompiledEvaluator<T> = (target: T, context: EvalContext) => unknown

function compileNode<T>(expr: Expr, varMap: Record<string, (t: T) => unknown>): CompiledEvaluator<T> {
  switch (expr.type) {
    case 'number': {
      const v = expr.value
      return () => v
    }
    case 'string': {
      const v = expr.value
      return () => v
    }
    case 'boolean': {
      const v = expr.value
      return () => v
    }
    case 'null':
      return () => null

    case 'variable': {
      const key = expr.path.join('.')
      const getter = varMap[key]
      if (!getter) {
        return () => {
          throw new Error(`Unknown variable: ${key}`)
        }
      }
      return (target) => getter(target)
    }

    case 'call': {
      const argFns = expr.args.map((a) => compileNode(a, varMap))
      if (expr.name === 'in_list') {
        const a0 = argFns[0]
        const a1 = argFns[1]
        return (target, context) =>
          evalInList(context, a0 ? a0(target, context) : undefined, a1 ? a1(target, context) : undefined)
      }
      const fn = STATIC_FUNCTIONS[expr.name]
      if (!fn) {
        const name = expr.name
        return () => {
          throw new Error(`Unknown function: ${name}`)
        }
      }
      if (argFns.length === 1) {
        const a0 = argFns[0]!
        return (target, context) => fn(a0(target, context))
      }
      if (argFns.length === 2) {
        const a0 = argFns[0]!
        const a1 = argFns[1]!
        return (target, context) => fn(a0(target, context), a1(target, context))
      }
      return (target, context) => {
        const args = new Array(argFns.length)
        for (let i = 0; i < argFns.length; i++) {
          args[i] = argFns[i]!(target, context)
        }
        return fn(...args)
      }
    }

    case 'unary': {
      const opFn = compileNode(expr.operand, varMap)
      if (expr.op === '!') return (target, context) => !opFn(target, context)
      if (expr.op === '-') {
        return (target, context) => {
          const val = opFn(target, context)
          return val === null ? null : -(val as number)
        }
      }
      return () => false
    }

    case 'binary': {
      const leftFn = compileNode(expr.left, varMap)
      const rightFn = compileNode(expr.right, varMap)

      switch (expr.op) {
        case '&&':
          return (target, context) => {
            const l = leftFn(target, context)
            return l ? rightFn(target, context) : l
          }
        case '||':
          return (target, context) => {
            const l = leftFn(target, context)
            return l ? l : rightFn(target, context)
          }
        case '+':
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            return l === null || r === null ? null : (l as number) + (r as number)
          }
        case '-':
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            return l === null || r === null ? null : (l as number) - (r as number)
          }
        case '*':
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            return l === null || r === null ? null : (l as number) * (r as number)
          }
        case '/':
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            if (l === null || r === null) return null
            return (r as number) === 0 ? Infinity : (l as number) / (r as number)
          }
        case '==':
          return (target, context) => leftFn(target, context) === rightFn(target, context)
        case '!=':
          return (target, context) => leftFn(target, context) !== rightFn(target, context)
        case '<':
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            return l !== null && r !== null && (l as number) < (r as number)
          }
        case '>':
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            return l !== null && r !== null && (l as number) > (r as number)
          }
        case '<=':
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            return l !== null && r !== null && (l as number) <= (r as number)
          }
        case '>=':
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            return l !== null && r !== null && (l as number) >= (r as number)
          }
        case 'contains': {
          // Pre-normalize constant right-hand string literal once at compile time
          if (expr.right.type === 'string') {
            const needle = normalizeForContains(expr.right.value)
            return (target, context) => {
              const l = leftFn(target, context)
              if (typeof l !== 'string') return false
              return normalizeForContains(l).includes(needle)
            }
          }
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            if (typeof l !== 'string' || typeof r !== 'string') return false
            return normalizeForContains(l).includes(normalizeForContains(r))
          }
        }
        case 'matches': {
          // Pre-compile constant right-hand regex pattern once at compile time
          if (expr.right.type === 'string') {
            const re = getCachedRegex(expr.right.value)
            if (!re) return () => false
            return (target, context) => {
              const l = leftFn(target, context)
              return typeof l === 'string' && re.test(l)
            }
          }
          return (target, context) => {
            const l = leftFn(target, context)
            const r = rightFn(target, context)
            if (typeof l !== 'string' || typeof r !== 'string') return false
            const re = getCachedRegex(r)
            return re !== null && re.test(l)
          }
        }
        default:
          return () => false
      }
    }
  }
}

const compiledTweetCache = new WeakMap<Expr, CompiledEvaluator<Omit<TweetData, 'element'>>>()
const compiledFeedItemCache = new WeakMap<Expr, CompiledEvaluator<Omit<FeedItem, 'element'>>>()

export function compileTweetExpr(expr: Expr): CompiledEvaluator<Omit<TweetData, 'element'>> {
  let fn = compiledTweetCache.get(expr)
  if (!fn) {
    fn = compileNode(expr, VARIABLE_MAP)
    compiledTweetCache.set(expr, fn)
  }
  return fn
}

export function compileFeedItemExpr(expr: Expr): CompiledEvaluator<Omit<FeedItem, 'element'>> {
  let fn = compiledFeedItemCache.get(expr)
  if (!fn) {
    fn = compileNode(expr, FEED_ITEM_VARIABLE_MAP)
    compiledFeedItemCache.set(expr, fn)
  }
  return fn
}

/** Evaluate an AST node against tweet data. Returns the runtime value. */
export function evaluate(expr: Expr, tweet: TweetData, context: EvalContext = DEFAULT_CONTEXT): unknown {
  return compileTweetExpr(expr)(tweet, context)
}

export const TWEET_VARIABLE_NAMES: readonly string[] = Object.keys(VARIABLE_MAP)
export const FEED_ITEM_VARIABLE_NAMES: readonly string[] = Object.keys(FEED_ITEM_VARIABLE_MAP)
export const STATIC_FUNCTION_NAMES: readonly string[] = Object.keys(STATIC_FUNCTIONS)

/** Evaluate an AST node against a generic FeedItem (Hacker News, Reddit, etc.). */
export function evaluateFeedItem(
  expr: Expr,
  item: Omit<FeedItem, 'element'>,
  context: EvalContext = DEFAULT_CONTEXT,
): unknown {
  return compileFeedItemExpr(expr)(item, context)
}
