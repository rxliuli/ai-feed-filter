/** Data extracted from a tweet — API data is the source of truth, element is from DOM */
export interface TweetData {
  /** The DOM article element */
  element: Element
  /** Tweet ID */
  tweetId: string
  /** Tweet text content */
  text: string
  /** Twitter numeric user ID */
  userId?: string
  /** @username */
  username: string
  /** Display name */
  displayName: string
  /** Avatar image URL */
  avatarUrl: string | null
  /** Whether the user has a blue (paid) checkmark */
  isBlueVerified: boolean
  /** Whether the user has a gray/gold verification badge */
  isVerified: boolean
  /** Verification type, e.g. "Business", "Government", or undefined */
  verifiedType?: string
  /** Whether this tweet is a reply */
  isReply: boolean
  /** Whether the tweet contains links */
  hasLinks: boolean
  /** Whether the tweet contains media */
  hasMedia: boolean
  /** User bio / description */
  bio?: string
  /** User location */
  location?: string
  /** User profile URL (resolved from t.co) */
  userUrl?: string
  /** Whether the user has a default profile (never customized banner) */
  defaultProfile?: boolean
  /** Whether the user has a default profile image (egg avatar) */
  defaultProfileImage?: boolean
  /** Tweet language code from Twitter API (e.g. "en", "ja", "zh") */
  lang?: string
  /** Number of followers */
  followerCount?: number
  /** Number of accounts the user follows */
  followingCount?: number
  /** Total number of tweets posted by the user */
  statusesCount?: number
  /** Account creation date */
  accountCreatedAt?: string
  /** Whether the account is protected (locked) */
  isProtected?: boolean
  /** Whether the current user follows this user */
  isFollowing?: boolean
  /** Whether this user follows the current user */
  isFollowedBy?: boolean
  /** Whether the current user is blocking this user */
  isBlocking?: boolean
  /** Whether this user is blocking the current user */
  isBlockedBy?: boolean
  /** Whether the current user is muting this user */
  isMuting?: boolean
  /** Whether this is a promoted (ad) tweet */
  isPromoted?: boolean
  /** Embedded quoted tweet (recursively up to 2 levels: L0 -> L1 -> L2) */
  quotedTweet?: Omit<TweetData, 'element'>

  // --- Community signal cache fields ---
  // Populated by a separate async hydration step (lib/signals/resolve.ts), never by the
  // DOM/API extractors above. `undefined` means "this account's signal has never been
  // resolved at all" (rule engine getters throw — see evaluator.ts); `null` means
  // "resolved successfully, this particular field genuinely has no value for this
  // account" (e.g. political/diplomatic/major-org accounts have no based_in; a "Web"
  // connection source has no region) — confirmed against 35+ real accounts, every field
  // below can independently be null. The hydration step always sets every key (never
  // partially) once an account resolves, so undefined vs. explicit null stays a clean
  // per-account, not per-field, distinction — see lib/signals/types.ts's ResolvedSignal.
  /** X's inferred current "account based in" location — a country or region/continent name */
  basedIn?: string | null
  basedInGranularity?: 'country' | 'region' | null
  /** X's own suspicion flag that this account is using a proxy/VPN (weak, dual-natured signal) */
  likelyProxy?: boolean | null
  /** App Store/Play payment region — more stable than basedIn */
  connectedRegion?: string | null
  /** Which store/platform connectedRegion came from (e.g. "App Store", "Android App", "Web") */
  connectedPlatform?: string | null
}
