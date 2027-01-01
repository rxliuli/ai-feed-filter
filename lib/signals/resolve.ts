/**
 * Client resolution algorithm for the community signal cache. Called from a background
 * hydration step, never inline during rule evaluation (the rule engine stays fully
 * synchronous — see lib/rules/expr/evaluator.ts).
 *
 * Runs in the MAIN world content script (filter.content.ts) — needs the captured Twitter
 * auth token (twitter-auth.ts, MAIN-world-only state) and direct IDB access, both fine to
 * use here. The filter-server calls (getSignal/submitSignal) are cross-origin from x.com
 * and would hit CORS if fetched directly from MAIN world, so those go through the
 * eventMessager bridge to bridge.content.ts (ISOLATED world) instead of importing
 * lib/api/filter-server.ts here — that module pulls in lib/message.ts's `messager`
 * (@webext-core/messaging's extension-API-backed instance), which throws
 * "This script should only be loaded in a browser extension" if it ends up bundled into
 * a MAIN-world script, since MAIN world has no real extension API access.
 */

import { eventMessager } from '../event-message'
import type { RemoteSignal, SubmitSignalObservation } from '../api/filter-server'
import type { SignalCacheWriteItem } from '../db'
import { fetchAboutAccount, AboutAccountRateLimitedError } from '../api/about-account'
import { hydrateBudget, tryReserve, syncFromServer, twitterCallSemaphore } from './rate-budget'
import type { ResolvedSignal } from './types'

/**
 * Known, accepted imprecision: RemoteSignal's per-field `undefined` ("not yet confirmed
 * by quorum") and explicit `null` ("quorum confirmed this account genuinely has no
 * value") both collapse to `null` here. ResolvedSignal has no third state to keep them
 * apart, and caching a field as "confirmed empty" a little early — when really it's just
 * unconfirmed-so-far and might reach quorum on a real value later — only costs a rule
 * failing to match for that one account until the local 30-day cache TTL expires, the
 * same order of imprecision already accepted throughout this design (rate limits,
 * confirm-before-serve, etc.). Not worth a fourth state for what should be a narrow case
 * in practice: a single observation submission carries all fields together, so fields
 * usually cross the quorum threshold in the same batch, not staggered field-by-field.
 */
function remoteToResolvedSignal(remote: RemoteSignal): ResolvedSignal {
  return {
    basedIn: remote.basedIn?.value ?? null,
    basedInGranularity: remote.basedIn?.granularity ?? null,
    connectedRegion: remote.connectedRegion ?? null,
    connectedPlatform: remote.connectedPlatform ?? null,
    likelyProxy: remote.likelyProxy ?? null,
  }
}

const SUBMIT_BATCH_SIZE = 25
const SUBMIT_FLUSH_DELAY_MS = 1500
const pendingSubmissions = new Map<string, ResolvedSignal>()
let submitFlushTimer: ReturnType<typeof setTimeout> | null = null
let pagehideHooked = false

/**
 * Flush all buffered freshly-resolved observations in a single `POST /api/signals/observations`
 * batch. Fire-and-forget: never blocks filtering, and failures are intentionally not retried
 * (the next double-miss naturally produces another observation).
 */
export async function flushPendingSignalSubmissions(): Promise<void> {
  if (submitFlushTimer) {
    clearTimeout(submitFlushTimer)
    submitFlushTimer = null
  }
  if (pendingSubmissions.size === 0) return

  const observations: SubmitSignalObservation[] = []
  for (const [accountId, signal] of pendingSubmissions) {
    observations.push({
      accountId,
      basedIn: signal.basedIn,
      granularity: signal.basedInGranularity,
      connectedRegion: signal.connectedRegion,
      connectedPlatform: signal.connectedPlatform,
      likelyProxy: signal.likelyProxy,
    })
    pendingSubmissions.delete(accountId)
  }

  const observerId = await eventMessager.sendMessage('getObserverId', undefined)
  await eventMessager.sendMessage('submitSignalsBatch', { observerId, observations })
}

/**
 * Coalesce freshly-resolved observations from a Twitter AboutAccount burst into one batch
 * upload (flushes at 25 items, after 1.5s of quiet, or on pagehide/teardown).
 *
 * Takes the already-`?? null`-coalesced ResolvedSignal, not the raw AboutAccountResult —
 * submitting straight from AboutAccountResult would silently drop any field that resolved
 * to "genuinely no value" (plain `undefined` there), since JSON.stringify omits undefined
 * keys entirely. That would defeat the point for e.g. political/major-org accounts: the
 * server needs an explicit `null` in the request body to ever learn "multiple observers
 * confirm this account has no based_in" — see SignalsService.getConfirmed's null-sentinel
 * handling — otherwise every other user has to independently burn their own rate limit
 * rediscovering the same "no data" for the same account, forever.
 */
function enqueueSubmission(accountId: string, signal: ResolvedSignal): void {
  if (!pagehideHooked && typeof window !== 'undefined') {
    pagehideHooked = true
    window.addEventListener('pagehide', () => {
      flushPendingSignalSubmissions().catch(() => {})
    })
  }
  pendingSubmissions.set(accountId, signal)
  if (pendingSubmissions.size >= SUBMIT_BATCH_SIZE) {
    flushPendingSignalSubmissions().catch(() => {})
  } else if (!submitFlushTimer) {
    submitFlushTimer = setTimeout(() => {
      submitFlushTimer = null
      flushPendingSignalSubmissions().catch(() => {})
    }, SUBMIT_FLUSH_DELAY_MS)
  }
}

async function resolveFromTwitter(accountId: string, screenName: string): Promise<ResolvedSignal | null> {
  // Reserve budget synchronously before spending it. This check-and-decrement is atomic
  // (no `await` inside it) — that's what stops concurrent calls in the same batch from
  // reading the same stale "remaining" and firing together past the real ceiling.
  hydrateBudget(await eventMessager.sendMessage('getTwitterRateLimitState', undefined))
  if (!tryReserve()) {
    return null
  }

  // Resolve directly from Twitter. Serialized via a semaphore — see rate-budget.ts for
  // why a burst of simultaneous requests is worth avoiding even when nominally in budget.
  await twitterCallSemaphore.acquire()
  try {
    const { result, rateLimit: newRateLimit } = await fetchAboutAccount(screenName)
    if (newRateLimit) {
      syncFromServer(newRateLimit)
      await eventMessager.sendMessage('setTwitterRateLimitState', newRateLimit)
    }
    if (!result) return null

    const signal: ResolvedSignal = {
      basedIn: result.basedIn ?? null,
      basedInGranularity: result.basedInGranularity ?? null,
      likelyProxy: result.likelyProxy ?? null,
      connectedRegion: result.connectedRegion ?? null,
      connectedPlatform: result.connectedPlatform ?? null,
    }
    await eventMessager.sendMessage('setConfirmedSignal', { accountId, signal })

    // Data minimization (see design doc): only ever upload what was JUST freshly resolved
    // via a real Twitter API call, i.e. after both caches missed. Coalesced into batch uploads.
    enqueueSubmission(accountId, signal)

    return signal
  } catch (err) {
    if (err instanceof AboutAccountRateLimitedError && err.rateLimit) {
      syncFromServer(err.rateLimit)
      await eventMessager.sendMessage('setTwitterRateLimitState', err.rateLimit)
    }
    return null
  } finally {
    twitterCallSemaphore.release()
  }
}

/**
 * Resolve one account's community signal, or null if unresolved (no local cache, no
 * confirmed server value, and either nothing new to learn or the local Twitter rate-limit
 * budget is exhausted). Null is a valid, expected outcome — callers must never wait/retry
 * synchronously on it; the rule engine simply treats the corresponding fields as unresolved
 * for this pass (see evaluator.ts).
 */
export async function resolveSignal(accountId: string, screenName: string): Promise<ResolvedSignal | null> {
  // 1. Local cache (confirmed or recently-checked-unconfirmed)
  const cached = await eventMessager.sendMessage('getSignalCacheEntry', accountId)
  if (cached) {
    return cached.state === 'confirmed' ? cached.signal : null
  }

  // 2. Ask filter-server. This is the whole point of the shared cache — most accounts
  // should resolve here without ever touching the caller's own Twitter rate-limit budget.
  try {
    const remote = await eventMessager.sendMessage('getSignal', accountId)
    if (remote) {
      const signal = remoteToResolvedSignal(remote)
      await eventMessager.sendMessage('setConfirmedSignal', { accountId, signal })
      return signal
    }
    await eventMessager.sendMessage('setUnconfirmedSignal', accountId)
  } catch (err) {
    console.warn('[Twitter Filter] getSignal failed:', err)
    // Transient network/server error — leave no local cache entry so this gets retried
    // soon, rather than caching a false "unconfirmed" for a full TTL window.
    return null
  }

  return resolveFromTwitter(accountId, screenName)
}

/**
 * Batched version of `resolveSignal`: collapses N per-account local IDB lookups and N
 * `GET /api/signals/:id` requests into 1 IDB read + 1 `POST /api/signals/batch` + 1 IDB write,
 * then falls through to the semaphore-serialized Twitter `AboutAccount` lookup only for
 * accounts that missed both caches.
 */
export async function resolveSignalsBatch(
  items: { accountId: string; screenName: string }[],
): Promise<Map<string, ResolvedSignal | null>> {
  const results = new Map<string, ResolvedSignal | null>()
  if (items.length === 0) return results

  const uniqueItems: { accountId: string; screenName: string }[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item.accountId || seen.has(item.accountId)) continue
    seen.add(item.accountId)
    uniqueItems.push(item)
  }
  if (uniqueItems.length === 0) return results

  // 1. Single batched local IndexedDB lookup
  const cachedMap = await eventMessager.sendMessage(
    'getSignalCacheEntries',
    uniqueItems.map((i) => i.accountId),
  )
  const localMisses: { accountId: string; screenName: string }[] = []
  for (const item of uniqueItems) {
    const entry = cachedMap[item.accountId]
    if (entry) {
      results.set(item.accountId, entry.state === 'confirmed' ? entry.signal : null)
    } else {
      localMisses.push(item)
    }
  }
  if (localMisses.length === 0) return results

  // 2. Single batched filter-server lookup for all local cache misses
  let remoteMap: Record<string, RemoteSignal | null>
  try {
    remoteMap = await eventMessager.sendMessage(
      'getSignalsBatch',
      localMisses.map((i) => i.accountId),
    )
  } catch (err) {
    console.warn('[Twitter Filter] getSignalsBatch failed:', err)
    for (const item of localMisses) {
      results.set(item.accountId, null)
    }
    return results
  }

  const cacheWrites: SignalCacheWriteItem[] = []
  const serverMisses: { accountId: string; screenName: string }[] = []
  for (const item of localMisses) {
    const remote = remoteMap[item.accountId]
    if (remote) {
      const signal = remoteToResolvedSignal(remote)
      results.set(item.accountId, signal)
      cacheWrites.push({ accountId: item.accountId, state: 'confirmed', signal })
    } else {
      cacheWrites.push({ accountId: item.accountId, state: 'unconfirmed' })
      serverMisses.push(item)
    }
  }
  if (cacheWrites.length > 0) {
    await eventMessager.sendMessage('setSignalCacheBatch', cacheWrites)
  }

  // 3. Only accounts that missed both local and server caches hit Twitter's AboutAccount API
  if (serverMisses.length > 0) {
    await Promise.all(
      serverMisses.map(async ({ accountId, screenName }) => {
        try {
          const signal = await resolveFromTwitter(accountId, screenName)
          results.set(accountId, signal)
        } catch {
          results.set(accountId, null)
        }
      }),
    )
  }

  return results
}
