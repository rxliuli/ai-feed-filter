import type { TweetData } from './types'
import type { ApiTweetData } from './api-parser'
import { extractTweetFromRelay, getRelayArticleInfo } from './relay-store'
import * as sel from './selectors'

function hasRichUserMetrics(data: ApiTweetData): boolean {
  return (
    data.followerCount !== undefined ||
    data.followingCount !== undefined ||
    data.statusesCount !== undefined ||
    data.accountCreatedAt !== undefined
  )
}

/**
 * Merge two parsed representations of the same tweet so sparse secondary fragments
 * (e.g. `TweetDetail`'s trailing metadata `tweet_result_by_rest_id` or minimal L2
 * quote fragments) never clobber rich relationship/count/reply fields already cached.
 */
function mergeApiTweetData(prev: ApiTweetData, next: ApiTweetData): ApiTweetData {
  const prevRich = hasRichUserMetrics(prev)
  const nextRich = hasRichUserMetrics(next)
  const primary = prevRich && !nextRich ? prev : next
  const fallback = primary === prev ? next : prev

  return {
    ...fallback,
    ...primary,
    text: primary.text.length >= fallback.text.length ? primary.text : fallback.text,
    userId: primary.userId ?? fallback.userId,
    avatarUrl: primary.avatarUrl ?? fallback.avatarUrl,
    verifiedType: primary.verifiedType || fallback.verifiedType,
    bio: primary.bio ?? fallback.bio,
    location: primary.location ?? fallback.location,
    userUrl: primary.userUrl ?? fallback.userUrl,
    lang: primary.lang ?? fallback.lang,
    followerCount: primary.followerCount ?? fallback.followerCount,
    followingCount: primary.followingCount ?? fallback.followingCount,
    statusesCount: primary.statusesCount ?? fallback.statusesCount,
    accountCreatedAt: primary.accountCreatedAt ?? fallback.accountCreatedAt,
    isReply: primary.isReply || fallback.isReply,
    isPromoted: primary.isPromoted || fallback.isPromoted,
    hasLinks: primary.hasLinks || fallback.hasLinks,
    hasMedia: primary.hasMedia || fallback.hasMedia,
    ...(primary.quotedTweet || fallback.quotedTweet
      ? {
          quotedTweet:
            primary.quotedTweet && fallback.quotedTweet
              ? mergeApiTweetData(fallback.quotedTweet, primary.quotedTweet)
              : (primary.quotedTweet ?? fallback.quotedTweet),
        }
      : {}),
  }
}

/**
 * In-memory cache of tweet data populated by Vista API interceptor and SSR GraphQL stream.
 * Keyed by tweet ID for direct lookup.
 */
export class TweetDataCache {
  private byTweetId = new Map<string, ApiTweetData>()
  private byUsername = new Map<string, ApiTweetData>()
  private maxSize: number

  constructor(maxSize = 1000) {
    this.maxSize = maxSize
  }

  /** Store parsed API data, merging sparse fragments and evicting oldest entries if over capacity */
  addAll(tweets: ApiTweetData[]): void {
    for (const t of tweets) {
      const existing = this.byTweetId.get(t.tweetId)
      const merged = existing ? mergeApiTweetData(existing, t) : t
      this.byTweetId.set(t.tweetId, merged)
      if (merged.username) {
        const unameKey = merged.username.toLowerCase()
        const existingByUser = this.byUsername.get(unameKey)
        if (!existingByUser || !hasRichUserMetrics(existingByUser) || hasRichUserMetrics(merged)) {
          this.byUsername.set(unameKey, merged)
        }
      }
    }
    // Evict oldest entries (Map preserves insertion order)
    while (this.byTweetId.size > this.maxSize) {
      const oldest = this.byTweetId.keys().next().value!
      const data = this.byTweetId.get(oldest)
      this.byTweetId.delete(oldest)
      if (data?.username) {
        this.byUsername.delete(data.username.toLowerCase())
      }
    }
  }

  getByTweetId(id: string): ApiTweetData | undefined {
    return this.byTweetId.get(id)
  }

  getByUsername(username: string): ApiTweetData | undefined {
    return this.byUsername.get(username.toLowerCase())
  }

  get size(): number {
    return this.byTweetId.size
  }
}

const RESERVED_PATHS = new Set(['compose', 'explore', 'home', 'i', 'messages', 'notifications', 'search', 'settings'])

/**
 * Extract tweet data from a DOM article element, using cached API data (or Relay Store
 * on X's new SSR frontend) as the source of truth.
 * Returns null for nested quote `<article>` elements or when no data is available.
 */
export function extractTweetFromDOM(articleEl: Element, cache: TweetDataCache): TweetData | null {
  // Ignore nested `<article>` elements (X's new Relay frontend renders L1 quotes as a nested `<article>`)
  if (articleEl.parentElement?.closest('article')) return null

  const isClassic = articleEl.getAttribute('data-testid') === 'tweet'
  // On New X Relay reposts, an outer `<article>` wraps the repost header plus a direct child `<article>`
  // holding the actual reposted tweet. Unwrap it when inspecting tweet-owned links/fibers/quote cards.
  const contentRoot = !isClassic ? (articleEl.querySelector(':scope > article') ?? articleEl) : articleEl

  // 1. Classic X: timestamp link (href like /username/status/123456)
  const timeLink = contentRoot.querySelector(sel.TWEET_TIME_LINK)
  const statusLink = timeLink?.closest('a')
  let href = statusLink?.getAttribute('href') ?? ''

  // 2. New X Relay frontend: parent `div[data-href*="/status/"]` on timeline & reply items
  if (!href) {
    href =
      articleEl.parentElement?.getAttribute('data-href') ??
      articleEl.parentElement?.parentElement?.getAttribute('data-href') ??
      ''
  }

  // 3. New X Relay frontend: direct status anchor inside L0 (excluding nested quote `<article>` / cards).
  // Accepts `/analytics`, `/quotes`, `/retweets`, `/likes` suffixes because SSR focal articles may omit
  // the localized timestamp anchor until client hydration while already rendering engagement links.
  if (!href) {
    for (const link of contentRoot.querySelectorAll('a[href*="/status/"]')) {
      if (link.closest('article') !== contentRoot) continue
      const enclosingRoleLink = link.closest('div[role="link"]')
      if (enclosingRoleLink && contentRoot.contains(enclosingRoleLink)) continue
      const candidate = link.getAttribute('href') ?? ''
      if (/\/status\/\d+(?:$|\?|\/(?:analytics|quotes|retweets|likes)(?:$|\?|\/))/.test(candidate)) {
        href = candidate
        break
      }
    }
  }

  const tweetIdMatch = href.match(/\/status\/(\d+)/)
  let tweetId = tweetIdMatch?.[1] ?? ''

  // 4. New X Relay frontend focal tweet before React hydration: ONLY the focal `<article>` on a
  // `/<screen_name>/status/<id>` page lacks an ancestor `[data-href]`. Match its own author link
  // against `location.pathname` so it resolves immediately from SSR stream cache before hydration.
  if (!tweetId && !isClassic && !articleEl.closest('[data-href]') && typeof location !== 'undefined') {
    const pathMatch = location.pathname.match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/)
    if (pathMatch?.[1] && pathMatch[2]) {
      const expectedAuthorHref = `/${pathMatch[1].toLowerCase()}`
      for (const link of contentRoot.querySelectorAll('a[href]')) {
        if (link.closest('article') !== contentRoot) continue
        const enclosingRoleLink = link.closest('div[role="link"]')
        if (enclosingRoleLink && contentRoot.contains(enclosingRoleLink)) continue
        if ((link.getAttribute('href') ?? '').toLowerCase() === expectedAuthorHref) {
          tweetId = pathMatch[2]
          break
        }
      }
    }
  }

  // 5. New X Relay frontend focal tweet fallback: read the exact tweet ID from React fiber props
  if (!tweetId) {
    tweetId =
      getRelayArticleInfo(contentRoot)?.tweetId ??
      (contentRoot !== articleEl ? getRelayArticleInfo(articleEl)?.tweetId : undefined) ??
      ''
  }

  // Extract username from user link (only used as fallback on classic X ads that lack a /status/ link)
  let username = ''
  if (!tweetId && isClassic) {
    const userLinks = articleEl.querySelectorAll('a[href]')
    for (const link of userLinks) {
      if (link.closest('article') !== articleEl) continue
      const linkHref = link.getAttribute('href') ?? ''
      const match = linkHref.match(/^\/([A-Za-z0-9_]+)$/)
      if (match?.[1] && !RESERVED_PATHS.has(match[1].toLowerCase())) {
        username = match[1]
        break
      }
    }
  }

  if (!tweetId && !username) return null

  // Look up exact API data by tweetId first, then Relay Store (for SSR-hydrated new X pages).
  // Only fall back to username lookup on classic X (promoted tweets without /status/ links),
  // never on un-hydrated new X SSR articles where username lookup could bind a different tweet
  // by the same author.
  let apiData = tweetId ? cache.getByTweetId(tweetId) : undefined
  if (!apiData) {
    const relayData =
      extractTweetFromRelay(contentRoot) ?? (contentRoot !== articleEl ? extractTweetFromRelay(articleEl) : null)
    if (relayData) {
      cache.addAll([relayData])
      apiData = relayData
    }
  }
  if (!apiData && isClassic && username) {
    apiData = cache.getByUsername(username)
  }
  if (!apiData) return null

  return {
    element: articleEl,
    ...apiData,
  }
}

/**
 * Locate embedded quote card containers (L1, and optionally L2) inside a tweet article.
 *
 * Supports both frontends:
 * - Classic X (`article[data-testid="tweet"]`): L1 is a bordered `div[role="link"][tabindex="0"]`
 *   containing `User-Name` / `Tweet-User-Avatar`; L2 is `[data-testid="nestedQuotePreview"]` inside L1.
 * - New X Relay frontend (no `data-testid`): L1 is a `div[role="link"]` wrapping a nested `<article>`;
 *   L2 is a `div[role="link"][data-navigation-stop]` inside that nested `<article>` containing a status link.
 */
export function findQuoteCardElements(articleEl: Element): Element[] {
  const isClassic = articleEl.getAttribute('data-testid') === 'tweet'

  if (!isClassic) {
    // Unwrap New X repost wrappers (`<article>` whose direct child `:scope > article` is the reposted tweet)
    // so the reposted tweet body is never mistaken for an L1 embedded quote card.
    const contentRoot = articleEl.querySelector(':scope > article') ?? articleEl
    const embeddedFrame = contentRoot.querySelector('[data-slot="embedded-tweet-frame"]')
    const nestedArticle = embeddedFrame?.querySelector('article') ?? contentRoot.querySelector('article')
    if (!nestedArticle) return []

    const parentRoleLink = embeddedFrame ?? nestedArticle.parentElement?.closest('div[role="link"]')
    const l1 = parentRoleLink && contentRoot.contains(parentRoleLink) ? parentRoleLink : nestedArticle

    const l2Candidates = nestedArticle.querySelectorAll('div[role="link"][data-navigation-stop]')
    for (const candidate of l2Candidates) {
      if (candidate.querySelector('a[href*="/status/"]')) {
        return [l1, candidate]
      }
    }
    return [l1]
  }

  const candidates = articleEl.querySelectorAll(sel.QUOTE_CARD_CANDIDATE)
  let l1: Element | null = null

  for (const el of candidates) {
    if (el.matches(sel.NESTED_QUOTE_CARD) || el.closest(sel.NESTED_QUOTE_CARD)) continue
    // Only match the outermost quote card candidate (ignore any nested role="link" inside it)
    const parentRoleLink = el.parentElement?.closest(sel.QUOTE_CARD_CANDIDATE)
    if (parentRoleLink && articleEl.contains(parentRoleLink)) continue
    if (el.querySelector(sel.USER_NAME) || el.querySelector(sel.USER_AVATAR)) {
      l1 = el
      break
    }
  }

  if (!l1) return []

  const l2 = l1.querySelector(sel.NESTED_QUOTE_CARD)
  if (l2 && (l2.querySelector(sel.USER_NAME) || l2.querySelector(sel.USER_AVATAR))) {
    return [l1, l2]
  }

  return [l1]
}
