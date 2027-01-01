/**
 * In-memory, synchronous Twitter (AboutAccountQuery) rate-limit budget tracking.
 *
 * Why not rely solely on the persisted IDB state (lib/db.ts)? resolveSignalsAndRescan
 * resolves a whole batch of newly-seen accounts concurrently (Promise.all in
 * filter.content.ts). With only an async IDB read as the gate, N concurrently-running
 * calls to resolveSignal() can all `await getTwitterRateLimitState()` and see the SAME
 * stale `remaining` before any of them has written back — JS only interleaves at `await`
 * points, so nothing prevents this. All N then proceed together, guaranteeing a burst of
 * 429s against the caller's real Twitter session right as the true limit is hit.
 *
 * A synchronous reservation closes that race: two statements with no `await` between
 * them can never interleave in JS, so check-and-decrement here is atomic for free.
 *
 * This module intentionally does NOT try to be perfectly correct across multiple x.com
 * tabs (module-level state isn't shared across tabs/content-script instances) — that's a
 * much rarer, lower-volume race than the within-tab concurrent-batch case this exists to
 * fix, and the safety margin below already bounds how bad a cross-tab overshoot can get.
 */

import type { RateLimitState } from '../api/about-account'

/** Stop treating budget as available this far before the real ceiling, so a burst never
 * actually trips a 429 on the user's real Twitter session. Not derived from a formula —
 * matches what's easy to reason about; tune from observed behavior if needed. */
export const SAFETY_MARGIN = 5

/** How many AboutAccountQuery calls may be in flight at once. Kept at 1: a burst of
 * simultaneous requests is itself a behavioral signal separate from staying under the
 * numeric quota (real human "About this account" visits don't fire several requests in
 * the same millisecond), and serializing gets natural spacing from network latency
 * (tens–~100ms per call, observed) without needing an extra artificial delay. */
export const MAX_CONCURRENT_CALLS = 1

let inMemoryRemaining: number | null = null
let inMemoryResetAt = 0

/**
 * Seed the in-memory counter from the last known persisted state. Safe to call before
 * every reservation attempt — won't clobber an in-progress window's optimistic
 * reservations with the (now stale) persisted value, since nothing's been written back
 * to IDB yet for that window.
 */
export function hydrateBudget(state: RateLimitState | undefined): void {
  if (!state) return
  if (inMemoryRemaining !== null && state.resetAt === inMemoryResetAt) return
  inMemoryRemaining = state.remaining
  inMemoryResetAt = state.resetAt
}

/**
 * Synchronous check-and-reserve — no `await` anywhere in this function, so concurrent
 * callers within the same batch can't race each other on the decision. Returns false
 * when there's nothing to spare (genuinely exhausted, or within the safety margin).
 */
export function tryReserve(): boolean {
  if (inMemoryRemaining === null || Date.now() >= inMemoryResetAt) {
    // Unknown or expired window — optimistically allow. The real ceiling (and a fresh
    // X-Rate-Limit-Remaining from the first response) corrects this either way.
    return true
  }
  if (inMemoryRemaining <= SAFETY_MARGIN) return false
  inMemoryRemaining--
  return true
}

/** Reconcile with the authoritative value from a real response (200 or 429) — always
 * overrides whatever the optimistic reservations above guessed. */
export function syncFromServer(state: RateLimitState): void {
  inMemoryRemaining = state.remaining
  inMemoryResetAt = state.resetAt
}

/** Test-only: drop back to "never hydrated" so tests don't leak state into each other. */
export function __resetForTests(): void {
  inMemoryRemaining = null
  inMemoryResetAt = 0
}

class Semaphore {
  private available: number
  private waiters: (() => void)[] = []
  constructor(max: number) {
    this.available = max
  }
  async acquire(): Promise<void> {
    if (this.available > 0) {
      this.available--
      return
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve))
  }
  release(): void {
    const next = this.waiters.shift()
    if (next) next()
    else this.available++
  }
}

export const twitterCallSemaphore = new Semaphore(MAX_CONCURRENT_CALLS)
