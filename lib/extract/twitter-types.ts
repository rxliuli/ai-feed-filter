// Minimal Twitter API types (trimmed from @rxliuli/twitter-typescript)

interface Url {
  url?: string
  display_url?: string
  expanded_url?: string
}

interface Media {
  url?: string
  indices?: [number, number]
}

interface TweetLegacy {
  full_text?: string
  display_text_range?: [number, number]
  lang?: string
  in_reply_to_status_id_str?: string
  entities?: {
    media?: Media[]
    urls?: Url[]
  }
}

/** New X Relay GraphQL tweet details fragment (replaces legacy.full_text / display_text_range) */
interface TweetDetails {
  full_text?: string
  display_text_range?: [number, number]
}

interface UserCore {
  screen_name: string
  name: string
  created_at?: string
}

export interface User {
  rest_id: string
  core: UserCore
  avatar?: { image_url?: string }
  is_blue_verified?: boolean
  is_following?: boolean
  is_followed_by?: boolean
  // `verified` is deprecated — as of Aug 2026 it is always `false` for every
  // account; the gray/gold badge is signaled only by `verified_type` being
  // present ("Business" / "Government"). Kept in the type for old responses.
  // In X's new Relay GraphQL schema, `is_blue_verified` also lives inside `verification`.
  verification?: { verified?: boolean; verified_type?: string; is_blue_verified?: boolean }
  location?: { location?: string }
  privacy?: { protected?: boolean }
  relationship_perspectives?: {
    following?: boolean
    followed_by?: boolean
    blocking?: boolean
    blocked_by?: boolean
    muting?: boolean
  }
  // x.com dropped `legacy` from the User GraphQL fragment entirely (2026-07,
  // confirmed platform-wide across every endpoint checked). Optional in minimal
  // nested-quote User fragments on X's new Relay frontend.
  relationship_counts?: { followers?: number; following?: number }
  tweet_counts?: { tweets?: number }
  profile_bio?: {
    description?: string
    entities?: {
      description?: { urls?: Url[] }
      url?: { urls?: Url[] }
    }
  }
  website?: { url?: string }
}

interface NoteTweet {
  note_tweet_results?: {
    result?: {
      text?: string
      entity_set?: {
        urls?: Url[]
      }
    }
  }
}

export interface TweetWithVisibilityResults {
  __typename: 'TweetWithVisibilityResults'
  tweet?: Tweet
}

interface QuotedTweetContainer {
  result?: Tweet | TweetWithVisibilityResults | { __typename?: string }
}

export interface Tweet {
  __typename?: string
  rest_id: string
  legacy?: TweetLegacy
  /** New X Relay GraphQL tweet details (contains full_text & display_text_range) */
  details?: TweetDetails
  /** New X Relay GraphQL URL entities */
  url_entities?: Url[]
  /** New X Relay GraphQL media entities */
  media_entities2?: Media[]
  /** New X Relay GraphQL reply target */
  reply_to_results?: { rest_id?: string; result?: unknown }
  core?: { user_results?: { result?: User } }
  note_tweet?: NoteTweet
  /** Classic X GraphQL L0 -> L1 quote tweet */
  quoted_status_result?: QuotedTweetContainer
  /** Classic X GraphQL L1 -> L2 nested quote tweet */
  nested_quoted_tweet_results?: QuotedTweetContainer
  /** New X Relay GraphQL quote tweet (used for both L0 -> L1 and L1 -> L2) */
  quoted_tweet_results?: QuotedTweetContainer
}
