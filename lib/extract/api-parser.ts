import type { Tweet, User } from './twitter-types'
import type { TweetData } from './types'
import { debug } from '@/lib/debug'

/** Partial tweet data extracted from API responses (no DOM element) */
export type ApiTweetData = Omit<TweetData, 'element'>

export const SSR_GRAPHQL_STREAM_EVENT = 'x-web:graphql-request-stream'
export const SSR_GRAPHQL_STREAM_SELECTOR = 'script[data-graphql-request-stream]'

/**
 * Parse Twitter GraphQL API response JSON and extract tweet data.
 * Twitter uses nested structures — this handles common timeline endpoints.
 */
export function parseTimelineResponse(json: unknown): ApiTweetData[] {
  const results: ApiTweetData[] = []
  try {
    collectTweetResults(json, results)
  } catch {
    // Silently ignore parse errors — API shape may vary
  }
  return results
}

/**
 * Parse X's new Relay SSR inline GraphQL stream payload (`x-web:graphql-request-stream`
 * CustomEvent `detail` or `<script type="application/json" data-graphql-request-stream>`
 * textContent). Accepts either a raw JSON string or a pre-parsed object/array; ignores
 * `null` end-of-stream sentinels and malformed JSON safely.
 */
export function parseGraphqlStreamPayload(payload: unknown): ApiTweetData[] {
  if (!payload) return []
  if (typeof payload === 'string') {
    const trimmed = payload.trim()
    if (!trimmed) return []
    try {
      return parseTimelineResponse(JSON.parse(trimmed))
    } catch {
      return []
    }
  }
  if (typeof payload === 'object') {
    return parseTimelineResponse(payload)
  }
  return []
}

/** Recursively walk the response looking for tweet_results objects */
function collectTweetResults(obj: unknown, results: ApiTweetData[], promoted = false): void {
  if (!obj || typeof obj !== 'object') return

  const record = obj as Record<string, unknown>

  // Detect promoted tweet context (classic `promotedMetadata` or new Relay `promoted_metadata`)
  if (record.promotedMetadata || record.promoted_metadata) {
    promoted = true
  }

  // Check if this is a tweet result object
  if (record.__typename === 'Tweet' || record.__typename === 'TweetWithVisibilityResults') {
    const tweet = (record.__typename === 'TweetWithVisibilityResults' ? (record as any).tweet : record) as Tweet
    const parsed = extractTweetData(tweet, promoted)
    if (parsed) {
      results.push(parsed)
    }
    return
  }

  // Recurse into arrays
  if (Array.isArray(obj)) {
    for (const item of obj) {
      collectTweetResults(item, results, promoted)
    }
    return
  }

  // Recurse into object values
  for (const value of Object.values(record)) {
    if (typeof value === 'object' && value !== null) {
      collectTweetResults(value, results, promoted)
    }
  }
}

const HTML_ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }
const MAX_QUOTE_DEPTH = 2

/** Resolve full tweet text (preferring note_tweet for long posts) and expand t.co links */
function resolveTweetText(tweet: Tweet): string {
  const noteResult = tweet.note_tweet?.note_tweet_results?.result
  const noteText = typeof noteResult?.text === 'string' && noteResult.text.length > 0 ? noteResult.text : null
  const rawFullText = noteText ?? tweet.details?.full_text ?? tweet.legacy?.full_text ?? ''

  // Extract media t.co substrings from new Relay `media_entities2` (explicit URL always; index slicing for full_text only)
  const mediaSubstrings: string[] = []
  if (tweet.media_entities2?.length) {
    const codePoints = !noteText ? Array.from(rawFullText) : null
    for (const media of tweet.media_entities2) {
      if (media.url) {
        mediaSubstrings.push(media.url)
      } else if (codePoints && media.indices && media.indices.length === 2) {
        const sub = codePoints.slice(media.indices[0], media.indices[1]).join('')
        if (sub.startsWith('https://t.co/')) mediaSubstrings.push(sub)
      }
    }
  }

  let text = rawFullText.replace(/&[^;]+;/g, (m) => HTML_ENTITIES[m] ?? m)

  // Strip leading @mentions for replies using display_text_range (indexed into full_text only)
  if (!noteText) {
    const range = tweet.details?.display_text_range ?? tweet.legacy?.display_text_range
    if (range && range[0] > 0) {
      text = text.slice(range[0]).trimStart()
    }
  }

  // Remove media t.co URLs (classic legacy.entities.media + new media_entities2)
  if (tweet.legacy?.entities?.media) {
    for (const media of tweet.legacy.entities.media) {
      if (media.url) text = text.replaceAll(media.url, '').trim()
    }
  }
  for (const sub of mediaSubstrings) {
    text = text.replaceAll(sub, '').trim()
  }

  // Replace URL t.co with expanded URLs across note_tweet, new url_entities, and classic legacy.entities.urls
  const allUrls = [
    ...(noteResult?.entity_set?.urls ?? []),
    ...(tweet.url_entities ?? []),
    ...(tweet.legacy?.entities?.urls ?? []),
  ]
  for (const url of allUrls) {
    if (!url.url) continue
    const replacement = url.expanded_url ?? url.display_url
    if (replacement) text = text.replaceAll(url.url, replacement)
  }

  // Strip any remaining unexpanded t.co links (e.g. quote-tweet or Relay card attachment URLs not in entities)
  text = text.replace(/[ \t]*https?:\/\/t\.co\/[A-Za-z0-9]+\b/gi, '').trim()
  return text
}

/** User bio + profile URL, with t.co links resolved to their expanded form */
interface ResolvedUserLinks {
  url?: string
  description?: string
}

/** Resolve t.co links in user description and profile URL */
function resolveUserLinks(user: User): ResolvedUserLinks {
  let url = user.website?.url
  if (url) {
    const urls = user.profile_bio?.entities?.url?.urls
    if (urls) {
      urls.forEach((it) => {
        if (it.url && (it.expanded_url || it.display_url)) {
          url = url!.replaceAll(it.url, it.expanded_url || it.display_url!)
        }
      })
    }
  }
  let description = user.profile_bio?.description?.replace(/&[^;]+;/g, (m) => HTML_ENTITIES[m] ?? m)
  if (description) {
    const urls = user.profile_bio?.entities?.description?.urls
    if (urls) {
      urls.forEach((it) => {
        if (it.url && (it.expanded_url || it.display_url)) {
          description = description!.replaceAll(it.url, it.expanded_url || it.display_url!)
        }
      })
    }
  }
  return { url, description }
}

// Warn at most once per page load so schema drift is visible without
// drowning the console. Past incident: silent catch masked a real bug for weeks.
let extractErrorWarned = false

/** Unwrap a quoted_status_result.result into a Tweet if available (ignoring tombstones/unavailable) */
function unwrapTweetResult(raw: unknown): Tweet | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  if (record.__typename === 'Tweet') return record as unknown as Tweet
  if (record.__typename === 'TweetWithVisibilityResults') {
    const inner = record.tweet
    if (inner && typeof inner === 'object') return inner as Tweet
  }
  return null
}

/** Extract tweet data from a typed Tweet object (recursively extracting quoted tweets up to MAX_QUOTE_DEPTH) */
export function extractTweetData(tweet: Tweet, isPromoted = false, quoteDepth = 0): ApiTweetData | null {
  try {
    if (!tweet.rest_id) return null

    const legacy = tweet.legacy
    const user = tweet.core?.user_results?.result as User | undefined
    if ((!legacy && !tweet.details) || !user?.core?.screen_name) return null

    // Resolve t.co links in user description
    const resolved = resolveUserLinks(user)

    const rp = user.relationship_perspectives

    let quotedTweet: ApiTweetData | undefined
    const rawQuoted =
      tweet.quoted_status_result?.result ??
      tweet.nested_quoted_tweet_results?.result ??
      tweet.quoted_tweet_results?.result
    if (quoteDepth < MAX_QUOTE_DEPTH && rawQuoted) {
      const unwrapped = unwrapTweetResult(rawQuoted)
      if (unwrapped) {
        const parsedQuoted = extractTweetData(unwrapped, false, quoteDepth + 1)
        if (parsedQuoted) quotedTweet = parsedQuoted
      }
    }

    const noteUrlsCount = tweet.note_tweet?.note_tweet_results?.result?.entity_set?.urls?.length ?? 0
    const avatarUrl = user.avatar?.image_url ?? null

    return {
      tweetId: tweet.rest_id,
      text: resolveTweetText(tweet),
      userId: user.rest_id,
      username: user.core.screen_name,
      displayName: user.core.name ?? user.core.screen_name,
      avatarUrl,
      isBlueVerified: Boolean(user.is_blue_verified ?? user.verification?.is_blue_verified),
      // `verification.verified` is now always `false` in the current API — X
      // deprecated the boolean (observed Aug 2026: every account returns false,
      // including Government/Business badge holders). The gray/gold badge is now
      // signaled by `verified_type` being present. Accept either signal so this
      // works against both old and new response shapes.
      isVerified: Boolean(user.verification?.verified || user.verification?.verified_type),
      verifiedType: user.verification?.verified_type,
      bio: resolved.description,
      location: user.location?.location || undefined,
      userUrl: resolved.url ?? undefined,
      // No `default_profile` equivalent exists anywhere on the current schema
      // (x.com dropped it, 2026-07) — this condition can no longer be true.
      defaultProfile: false,
      // No `default_profile_image` equivalent exists either — derive the
      // egg-avatar signal from the avatar URL itself instead.
      defaultProfileImage: Boolean(avatarUrl?.includes('default_profile_images')),
      lang: legacy?.lang ?? undefined,
      followerCount: user.relationship_counts?.followers,
      followingCount: user.relationship_counts?.following,
      statusesCount: user.tweet_counts?.tweets,
      accountCreatedAt: user.core.created_at,
      isProtected: user.privacy?.protected ?? false,
      isReply: Boolean(
        legacy?.in_reply_to_status_id_str || tweet.reply_to_results?.rest_id || tweet.reply_to_results?.result,
      ),
      hasLinks: (legacy?.entities?.urls?.length ?? 0) > 0 || (tweet.url_entities?.length ?? 0) > 0 || noteUrlsCount > 0,
      hasMedia: Boolean(legacy?.entities?.media?.length || tweet.media_entities2?.length),
      isFollowing: rp?.following ?? user.is_following ?? false,
      isFollowedBy: rp?.followed_by ?? user.is_followed_by ?? false,
      isBlocking: rp?.blocking ?? false,
      isBlockedBy: rp?.blocked_by ?? false,
      isMuting: rp?.muting ?? false,
      isPromoted,
      ...(quotedTweet ? { quotedTweet } : {}),
    }
  } catch (err) {
    const msg = `extractTweetData failed for tweet ${tweet?.rest_id ?? '(unknown)'} — likely API schema drift:`
    // Debug mode logs every failure; production logs at most once per page load so
    // a persistent shape drift stays visible without drowning the console.
    debug.error(msg, err)
    if (!extractErrorWarned) {
      extractErrorWarned = true
      console.warn(msg, err)
    }
    return null
  }
}
