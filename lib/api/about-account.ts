/**
 * X's "About this account" GraphQL query — runs in MAIN world content script (same-origin
 * as x.com, no CORS proxy needed, unlike filter-server calls). Response shape verified live
 * 2026-07-22 against 35+ real accounts:
 *
 *   data.user_result_by_screen_name.result.rest_id                   -> numeric account id
 *   data.user_result_by_screen_name.result.about_profile.account_based_in    -> "Thailand" | "North America" | ...
 *   data.user_result_by_screen_name.result.about_profile.location_accurate  -> false when X suspects a proxy/VPN
 *   data.user_result_by_screen_name.result.about_profile.source             -> "Thailand App Store" | "Uzbekistan Android App" | "Web" | ...
 *
 * `source` is region + platform run together as one string — split into
 * `connectedRegion` + `connectedPlatform` (see parseSource) rather than discarding the
 * platform half, since it's itself potentially a useful signal (e.g. spam infra skewing
 * toward one install method), not just noise to strip. `source` can ALSO be a bare
 * platform token with no region at all ("Web" — common for brand/celebrity accounts
 * managed via dashboard rather than a personal app install) — see PURE_PLATFORM_SOURCES.
 *
 * EVERY field below (based_in, location_accurate, source) can be independently absent on
 * an otherwise-successful response — confirmed against real accounts, not assumed:
 * political/diplomatic/major-org accounts (heads of state, the UN, WHO) reliably have
 * about_profile with location_accurate present but NO account_based_in/source at all
 * (a deliberate exemption, not a glitch), and location_accurate itself is sometimes
 * absent even when source/based_in ARE present. So `undefined` on AboutAccountResult
 * means "field genuinely not returned for this account" and must be treated as a
 * legitimate resolved-null, not as "resolution incomplete" — see how resolve.ts
 * constructs ResolvedSignal (every field explicit value-or-null, never left undefined)
 * and evaluator.ts's getters (throw only when the WHOLE account was never resolved).
 *
 * The query ID in the URL is a versioned hash X rotates periodically — a 404/non-200 here
 * is treated the same as any other resolution failure (see resolveSignal), not a hard error.
 */

import { getAuth, getCsrfToken } from './twitter-auth'

const ABOUT_ACCOUNT_QUERY_ID = 'TzOG2twZEfhr9KmClvVVqA'

// X falls back to a continent-level bucket when its confidence in a country-level
// answer is too low. There's no separate machine-readable granularity field in the
// response — infer it from membership in this fixed, small set.
const KNOWN_REGIONS = new Set([
  'North America',
  'South America',
  'Europe',
  'Asia',
  'Africa',
  'Oceania',
  'Australia',
  'Antarctica',
])

export interface RateLimitState {
  remaining: number
  resetAt: number // ms epoch
}

/**
 * All fields uniformly optional, never explicitly null at this layer — `undefined` means
 * "this API response didn't include a usable value here," regardless of why (field
 * absent entirely, or present but parsed to nothing — e.g. a bare "Web" source has no
 * region component). Converting that into "genuinely resolved, no data" (null) vs
 * "never resolved at all" (still undefined) happens in exactly one place — see
 * resolve.ts's construction of ResolvedSignal — so callers don't have to reason about
 * two different flavors of "empty" at two different layers.
 */
export interface AboutAccountResult {
  accountId: string
  basedIn?: string
  basedInGranularity?: 'country' | 'region'
  likelyProxy?: boolean
  connectedRegion?: string
  connectedPlatform?: string
}

export class AboutAccountRateLimitedError extends Error {
  constructor(public rateLimit?: RateLimitState) {
    super('AboutAccountQuery rate limited')
    this.name = 'AboutAccountRateLimitedError'
  }
}

function parseRateLimitHeaders(res: Response): RateLimitState | undefined {
  const remaining = res.headers.get('x-rate-limit-remaining')
  const reset = res.headers.get('x-rate-limit-reset')
  if (remaining === null || reset === null) return undefined
  const remainingNum = Number(remaining)
  const resetSec = Number(reset)
  if (!Number.isFinite(remainingNum) || !Number.isFinite(resetSec)) return undefined
  return { remaining: remainingNum, resetAt: resetSec * 1000 }
}

// The `source` field's suffix varies by the platform the account is "connected via" —
// confirmed empirically ("XXX App Store" for iOS/desktop, "XXX Android App" seen in real
// traffic 2026-07-22). This list is necessarily best-effort, not exhaustive. Deliberately
// NOT normalized into a fixed enum of platform values — we've already been wrong once
// about the full set of suffixes X uses, so rule authors needing to match "any Android
// variant" should use `user.connected_platform contains "Android"` rather than the engine
// trying to bucket everything into a closed set it doesn't actually know.
const KNOWN_SOURCE_SUFFIXES = / (App Store|Android App|Play Store|Google Play)$/

// `source` is sometimes a bare platform token with no region component at all — "Web"
// confirmed common (CNN, X, kanyewest, instagram, YouTube, TikTok_US, horse_ebooks,
// pewdiepie — brand/celebrity accounts managed via browser dashboard rather than a
// personal app install). Best-effort, not exhaustive, same caveat as the suffix list.
const PURE_PLATFORM_SOURCES = new Set(['Web'])

/**
 * Split `source` into region + platform — both independently nullable. Three real cases,
 * confirmed against live data:
 *   "Thailand App Store"  -> { region: "Thailand", platform: "App Store" }
 *   "Web"                 -> { region: null, platform: "Web" }         (no region at all)
 *   "Japan Web Browser"   -> { region: "Japan Web Browser", platform: null }  (unrecognized
 *                             suffix — kept whole rather than guessing where region ends)
 */
export function parseSource(source: string): { region: string | null; platform: string | null } {
  if (PURE_PLATFORM_SOURCES.has(source)) return { region: null, platform: source }
  const match = source.match(KNOWN_SOURCE_SUFFIXES)
  if (!match) return { region: source, platform: null }
  return { region: source.slice(0, match.index), platform: match[1] ?? null }
}

export function inferGranularity(basedIn: string): 'country' | 'region' {
  return KNOWN_REGIONS.has(basedIn) ? 'region' : 'country'
}

/**
 * Fetch X's own "About this account" data for a screen name. Returns `{ result, rateLimit }`
 * — `result` is null when the account has no data or the request failed for a reason other
 * than rate limiting (caller should treat that the same as "unresolved"). Throws
 * `AboutAccountRateLimitedError` specifically on 429 so the caller can persist the fresh
 * rate-limit window without confusing it with a generic failure.
 */
export async function fetchAboutAccount(
  screenName: string,
): Promise<{ result: AboutAccountResult | null; rateLimit?: RateLimitState }> {
  const auth = getAuth()
  const csrf = getCsrfToken()
  if (!auth || !csrf) {
    return { result: null }
  }

  const url = `https://x.com/i/api/graphql/${ABOUT_ACCOUNT_QUERY_ID}/AboutAccountQuery?variables=${encodeURIComponent(
    JSON.stringify({ screenName }),
  )}`

  let res: Response
  try {
    res = await fetch(url, {
      headers: { authorization: auth, 'x-csrf-token': csrf },
      credentials: 'include',
    })
  } catch (err) {
    console.warn('[Twitter Filter] AboutAccountQuery network error:', err)
    return { result: null }
  }

  const rateLimit = parseRateLimitHeaders(res)

  if (res.status === 429) {
    throw new AboutAccountRateLimitedError(rateLimit)
  }
  if (!res.ok) {
    return { result: null, rateLimit }
  }

  try {
    const json = await res.json()
    const user = json?.data?.user_result_by_screen_name?.result
    const aboutProfile = user?.about_profile
    if (!user?.rest_id || !aboutProfile) {
      return { result: null, rateLimit }
    }

    const result: AboutAccountResult = { accountId: String(user.rest_id) }
    if (typeof aboutProfile.account_based_in === 'string') {
      result.basedIn = aboutProfile.account_based_in
      result.basedInGranularity = inferGranularity(aboutProfile.account_based_in)
    }
    if (typeof aboutProfile.location_accurate === 'boolean') {
      result.likelyProxy = !aboutProfile.location_accurate
    }
    if (typeof aboutProfile.source === 'string') {
      const { region, platform } = parseSource(aboutProfile.source)
      if (region !== null) result.connectedRegion = region
      if (platform !== null) result.connectedPlatform = platform
    }
    return { result, rateLimit }
  } catch (err) {
    console.warn('[Twitter Filter] AboutAccountQuery parse error:', err)
    return { result: null, rateLimit }
  }
}
