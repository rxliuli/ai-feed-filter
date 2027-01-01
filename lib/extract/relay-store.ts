import { extractTweetData, type ApiTweetData } from './api-parser'
import type { Tweet } from './twitter-types'

interface RelayRecord {
  __typename?: string
  __ref?: string
  __refs?: Array<string | null>
  [key: string]: unknown
}

interface RelayRecordSource {
  get(id: string): RelayRecord | null | undefined
}

interface RelayEnvironmentLike {
  getStore(): {
    getSource(): RelayRecordSource
  }
}

interface ReactFiberLike {
  return?: ReactFiberLike | null
  memoizedProps?: Record<string, unknown> | null
}

let cachedRelayEnv: RelayEnvironmentLike | null = null

function getReactFiber(el: Element): ReactFiberLike | null {
  for (const key of Object.keys(el)) {
    if (key.startsWith('__reactFiber')) {
      return (el as unknown as Record<string, ReactFiberLike>)[key] ?? null
    }
  }
  return null
}

/** Check whether React has attached a fiber to a DOM element (i.e. SSR hydration completed on it) */
export function hasReactFiber(el: Element): boolean {
  return getReactFiber(el) !== null
}

function findRelayEnvironment(startFiber: ReactFiberLike): RelayEnvironmentLike | null {
  if (cachedRelayEnv) {
    try {
      if (cachedRelayEnv.getStore?.()?.getSource?.()) return cachedRelayEnv
    } catch {
      cachedRelayEnv = null
    }
  }

  let cur: ReactFiberLike | null | undefined = startFiber
  let steps = 0
  while (cur && steps < 500) {
    steps++
    const p = cur.memoizedProps
    if (p && typeof p === 'object') {
      const value = p.value as Record<string, unknown> | undefined
      if (value && typeof value === 'object') {
        const env = (value.environment ?? value) as Partial<RelayEnvironmentLike>
        if (typeof env.getStore === 'function') {
          cachedRelayEnv = env as RelayEnvironmentLike
          return cachedRelayEnv
        }
      }
      const directEnv = p.environment as Partial<RelayEnvironmentLike> | undefined
      if (directEnv && typeof directEnv.getStore === 'function') {
        cachedRelayEnv = directEnv as RelayEnvironmentLike
        return cachedRelayEnv
      }
    }
    cur = cur.return
  }
  return null
}

export interface RelayArticleInfo {
  recordId: string
  tweetId: string | null
  isPromoted: boolean
}

/** Decode a Relay global ID like base64("Tweet:2125564959371514288") to "2125564959371514288" */
export function decodeRelayTweetId(relayId: string): string | null {
  if (/^\d+$/.test(relayId)) return relayId
  try {
    const decoded = atob(relayId)
    const match = decoded.match(/(?:^|:)(\d+)$/)
    return match?.[1] ?? null
  } catch {
    return null
  }
}

/** Inspect React fiber ancestors of an `<article>` on X's new Relay frontend */
export function getRelayArticleInfo(articleEl: Element): RelayArticleInfo | null {
  const fiber = getReactFiber(articleEl)
  if (!fiber) return null

  let cur: ReactFiberLike | null | undefined = fiber
  let recordId: string | null = null
  let isPromoted = false

  for (let steps = 0; cur && steps < 25; steps++) {
    const p = cur.memoizedProps
    if (p && typeof p === 'object') {
      if (!recordId) {
        const tweetProp = p.tweet as { __id?: unknown } | undefined
        if (typeof tweetProp?.__id === 'string') {
          recordId = tweetProp.__id
        }
      }
      if (!isPromoted && 'promotion' in p && p.promotion) {
        isPromoted = true
      }
    }
    cur = cur.return
  }

  if (!recordId) return null
  return {
    recordId,
    tweetId: decodeRelayTweetId(recordId),
    isPromoted,
  }
}

const MAX_DEREF_DEPTH = 16

/** Dereference Relay normalized store records (`__ref` / `__refs`) into a plain Tweet tree */
function dereferenceRelayRecord(
  source: RelayRecordSource,
  raw: unknown,
  depth = 0,
  ancestors = new Set<string>(),
): unknown {
  if (!raw || typeof raw !== 'object' || depth > MAX_DEREF_DEPTH) return raw

  if (Array.isArray(raw)) {
    return raw.map((item) => dereferenceRelayRecord(source, item, depth + 1, ancestors))
  }

  const rec = raw as RelayRecord
  if (typeof rec.__ref === 'string') {
    if (ancestors.has(rec.__ref)) return undefined
    const target = source.get(rec.__ref)
    if (!target) return undefined
    const nextAncestors = new Set(ancestors)
    nextAncestors.add(rec.__ref)
    return dereferenceRelayRecord(source, target, depth, nextAncestors)
  }

  if (Array.isArray(rec.__refs)) {
    return rec.__refs
      .filter((ref): ref is string => typeof ref === 'string' && !ancestors.has(ref))
      .map((ref) => {
        const target = source.get(ref)
        if (!target) return undefined
        const nextAncestors = new Set(ancestors)
        nextAncestors.add(ref)
        return dereferenceRelayRecord(source, target, depth, nextAncestors)
      })
      .filter((item) => item !== undefined)
  }

  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rec)) {
    // Skip internal Relay client-extension fields and noisy metadata not needed for tweet extraction
    if (k.startsWith('$') || (k.startsWith('__') && k !== '__typename')) continue
    if (
      k === 'edit_control' ||
      k === 'birdwatch_pivot' ||
      k === 'grok_translated_post_with_availability' ||
      k === 'grok_analysis_followups' ||
      k === 'card' ||
      k === 'article' ||
      k === 'unmention_data'
    ) {
      continue
    }
    if (v && typeof v === 'object') {
      out[k] = dereferenceRelayRecord(source, v, depth + 1, ancestors)
    } else {
      out[k] = v
    }
  }
  return out
}

/**
 * Extract tweet data directly from X's new Relay Store for SSR-hydrated tweets
 * (where no client GraphQL request was made, e.g. direct navigation to `/status/...`).
 */
export function extractTweetFromRelay(articleEl: Element): ApiTweetData | null {
  const fiber = getReactFiber(articleEl)
  if (!fiber) return null

  const info = getRelayArticleInfo(articleEl)
  if (!info) return null

  const env = findRelayEnvironment(fiber)
  if (!env) return null

  try {
    const source = env.getStore().getSource()
    const rawTweet = source.get(info.recordId)
    if (!rawTweet) return null
    const plain = dereferenceRelayRecord(source, rawTweet, 0, new Set([info.recordId])) as Tweet | null
    if (!plain || typeof plain !== 'object') return null
    return extractTweetData(plain, info.isPromoted)
  } catch {
    return null
  }
}
