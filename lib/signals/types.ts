/**
 * Community signal cache types.
 *
 * Every field is required (not `?:`) and nullable. Verified against 35+ real accounts
 * (2026-07-22): each field can be independently, legitimately absent even on an
 * otherwise-successful resolution — e.g. political/diplomatic/major-org accounts
 * (heads of state, the UN, WHO) consistently have no based_in at all while still
 * resolving successfully, and a bare "Web" source has no region component. So there is
 * no field here that's "always present when the others are," unlike what an earlier,
 * smaller sample suggested. Every construction site (see resolve.ts) must explicitly
 * decide value-vs-null for each field — the type system enforces this so a future
 * field can't silently regress to "sometimes just forgotten," which would make the
 * corresponding TweetData field stay `undefined` and throw as if never resolved at all
 * (permanently, since the signal is otherwise cached as confirmed) — see evaluator.ts.
 */
export interface ResolvedSignal {
  basedIn: string | null
  basedInGranularity: 'country' | 'region' | null
  likelyProxy: boolean | null
  connectedRegion: string | null
  connectedPlatform: string | null
}

/**
 * Local IDB 3-state cache entry, keyed by numeric account id (never screen_name —
 * handles are mutable and get recycled after account deletion).
 *
 * `'confirmed'` and `'unconfirmed'` are stored explicitly; "never checked" is simply
 * the absence of a row for that accountId — no need for a third stored state.
 */
export type SignalCacheEntry =
  | { accountId: string; state: 'confirmed'; signal: ResolvedSignal; cachedAt: number }
  | { accountId: string; state: 'unconfirmed'; cachedAt: number }
