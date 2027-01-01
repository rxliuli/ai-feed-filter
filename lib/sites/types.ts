import type { AiDisplayMode } from '@/lib/ai/types'

export type PlatformId = 'x' | 'hackernews' | 'reddit' | 'youtube' | 'bluesky' | 'threads' | 'linkedin' | 'substack'

/** Platforms currently adapted and enabled in this build */
export const ACTIVE_PLATFORMS = [
  'x',
  'hackernews',
  'reddit',
  'youtube',
  'bluesky',
  'threads',
  'linkedin',
  'substack',
] as const satisfies readonly PlatformId[]

export type ActivePlatformId = (typeof ACTIVE_PLATFORMS)[number]

export interface PlatformMeta {
  id: PlatformId
  name: string
  shortName: string
  domain: string
  /** Browser tab URL match patterns used for broadcasting live reload events */
  urlPatterns: string[]
  /** Whether native auto-block action is supported on this platform */
  supportsBlock: boolean
  /** Prefix displayed before author handles (e.g. '@', 'u/', '') */
  authorPrefix: string
  /** Placeholder expression shown in the rule editor */
  exampleCondition: string
  /** Concise field hint shown in the rule editor */
  fieldsHint: string
  /** Heading anchor on https://store.rxliuli.com/blog/rule-reference/ */
  docAnchor: string
}

export const PLATFORM_META: Record<ActivePlatformId, PlatformMeta> = {
  x: {
    id: 'x',
    name: 'X (Twitter)',
    shortName: 'X',
    domain: 'x.com',
    urlPatterns: ['*://x.com/*'],
    supportsBlock: true,
    authorPrefix: '@',
    exampleCondition: "tweet.text contains 'spam'\n|| user.description contains 'scam'",
    fieldsHint: 'tweet.text, user.screen_name, user.blue_verified, user.followers, user.based_in ...',
    docAnchor: 'x-twitter-fields',
  },
  hackernews: {
    id: 'hackernews',
    name: 'Hacker News',
    shortName: 'HN',
    domain: 'news.ycombinator.com',
    urlPatterns: ['*://news.ycombinator.com/*'],
    supportsBlock: false,
    authorPrefix: '',
    exampleCondition: "post.domain contains 'medium.com'\n|| post.title contains 'Show HN'",
    fieldsHint: 'post.title, post.text, post.domain, post.url, post.points, author.handle, item.kind',
    docAnchor: 'hacker-news-fields',
  },
  reddit: {
    id: 'reddit',
    name: 'Reddit',
    shortName: 'Reddit',
    domain: 'reddit.com',
    urlPatterns: ['*://*.reddit.com/*'],
    supportsBlock: false,
    authorPrefix: 'u/',
    exampleCondition: "post.subreddit == 'cryptocurrency'\n|| post.title contains 'airdrop'",
    fieldsHint: 'post.title, post.text, post.subreddit, post.domain, post.score, post.is_promoted, author.handle',
    docAnchor: 'reddit-fields',
  },
  youtube: {
    id: 'youtube',
    name: 'YouTube Comments',
    shortName: 'YouTube',
    domain: 'youtube.com · music.youtube.com',
    urlPatterns: ['*://www.youtube.com/*', '*://music.youtube.com/*'],
    supportsBlock: false,
    authorPrefix: '@',
    exampleCondition: "post.text contains 'telegram'\n|| post.text contains 'whatsapp'",
    fieldsHint: 'post.text, post.score, author.handle, author.verified, item.kind',
    docAnchor: 'youtube-comments-fields',
  },
  bluesky: {
    id: 'bluesky',
    name: 'Bluesky',
    shortName: 'Bluesky',
    domain: 'bsky.app',
    urlPatterns: ['*://bsky.app/*'],
    supportsBlock: false,
    authorPrefix: '@',
    exampleCondition: "post.text contains 'crypto'\n|| author.handle contains '.bot.'",
    fieldsHint: 'post.text, post.score, post.lang, post.url, author.handle, item.kind',
    docAnchor: 'bluesky-fields',
  },
  threads: {
    id: 'threads',
    name: 'Threads',
    shortName: 'Threads',
    domain: 'threads.com',
    urlPatterns: ['*://www.threads.com/*', '*://www.threads.net/*'],
    supportsBlock: false,
    authorPrefix: '@',
    exampleCondition: "post.text contains 'giveaway'\n|| author.handle == 'spammer'",
    fieldsHint: 'post.text, post.url, author.handle, author.verified, item.kind',
    docAnchor: 'threads-fields',
  },
  linkedin: {
    id: 'linkedin',
    name: 'LinkedIn',
    shortName: 'LinkedIn',
    domain: 'linkedin.com',
    urlPatterns: ['*://www.linkedin.com/*'],
    supportsBlock: false,
    authorPrefix: '',
    exampleCondition: "post.is_promoted == true\n|| post.text contains 'excited to announce'",
    fieldsHint: 'post.text, post.is_promoted, author.handle, author.name, item.kind',
    docAnchor: 'linkedin-fields',
  },
  substack: {
    id: 'substack',
    name: 'Substack Notes',
    shortName: 'Substack',
    domain: 'substack.com',
    urlPatterns: ['*://substack.com/*'],
    supportsBlock: false,
    authorPrefix: '@',
    exampleCondition: "post.text contains 'subscribe'\n|| author.handle == 'spammer'",
    fieldsHint: 'post.text, post.url, post.domain, author.handle, author.name, item.kind',
    docAnchor: 'substack-fields',
  },
}

export function isActivePlatform(value: unknown): value is ActivePlatformId {
  return typeof value === 'string' && (ACTIVE_PLATFORMS as readonly string[]).includes(value)
}

export function isPlatformId(value: unknown): value is PlatformId {
  return (
    value === 'x' ||
    value === 'hackernews' ||
    value === 'reddit' ||
    value === 'youtube' ||
    value === 'threads' ||
    value === 'bluesky' ||
    value === 'linkedin' ||
    value === 'substack'
  )
}

export function getActivePlatformUrlPatterns(): string[] {
  return ACTIVE_PLATFORMS.flatMap((id) => PLATFORM_META[id].urlPatterns)
}

export function getPlatformUrlPatterns(platform?: PlatformId): string[] {
  if (platform && isActivePlatform(platform)) {
    return PLATFORM_META[platform].urlPatterns
  }
  return getActivePlatformUrlPatterns()
}

/** Normalized content item extracted from any supported platform */
export interface FeedItem {
  platform: PlatformId
  /** Stable platform-scoped identifier (e.g. HN item id, Reddit fullname t3_/t1_) */
  id: string
  kind: 'post' | 'comment'
  title?: string
  /** Body text (for posts without body, may be empty while title is populated) */
  text: string
  url?: string
  domain?: string
  /** Community / subreddit (e.g. "programming") */
  community?: string
  /** Optional surrounding page/parent title (e.g. YouTube video title or Reddit thread title) for AI context only */
  contextTitle?: string
  author: {
    handle: string
    name?: string
    verified?: boolean
  }
  score?: number
  lang?: string
  isPromoted?: boolean
  /** When true (e.g. own post/comment, channel creator, or followed author), skip filtering */
  skipFilter?: boolean
  /** Root DOM element representing this item */
  element: Element
}

export type SiteActionDecision =
  | {
      kind: 'rule'
      ruleName: string
      action: 'mark' | 'hide'
    }
  | {
      kind: 'ai'
      topicId: string
      topicName: string
      score: number
      displayMode: AiDisplayMode
    }

export interface SiteActionCallbacks {
  initialExpanded?: boolean
  onExpand: () => void
  onToggleExpand?: (expanded: boolean) => boolean | void
  onFeedback?: () => void
}

export interface SiteAdapter {
  id: ActivePlatformId
  /** Observe the current document and invoke onItems whenever new/updated FeedItems appear */
  observe(onItems: (items: FeedItem[]) => void): () => void
  /**
   * Optional batch read phase invoked before any `applyAction` DOM mutations in `processItems()`.
   * Adapters that inspect computed styles (e.g. border checks) use this to read all items once
   * without triggering interleaved write-then-read layout thrashing.
   */
  prepareActions?(items: FeedItem[]): void
  /** Apply collapse ('mark'/'collapsed') or hide ('hide'/'hidden') to an item's DOM */
  applyAction(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks): void
  /** Remove any applied collapse/hide state from an item's DOM */
  clearAction(item: FeedItem): void
}

const MAX_CONTEXT_TITLE_CHARS = 80

/** Build the item's own core text (title + body) without surrounding page/community prefixes. */
export function getFeedItemCoreText(item: FeedItem): string {
  const title = item.title?.trim() ?? ''
  const text = item.text.trim()
  if (title && text && !text.startsWith(title)) {
    return `${title}\n${text}`
  }
  return title || text
}

/** Build the plain text string sent to AI classification for a FeedItem (including lightweight platform context). */
export function getFeedItemAiText(item: FeedItem): string {
  const core = getFeedItemCoreText(item)
  if (!core) return ''

  const contextTitle = item.contextTitle?.trim().replace(/\s+/g, ' ').slice(0, MAX_CONTEXT_TITLE_CHARS)

  if (item.platform === 'reddit' && item.community) {
    const prefix =
      item.kind === 'comment' && contextTitle ? `[r/${item.community} | ${contextTitle}]\n` : `[r/${item.community}] `
    return `${prefix}${core}`
  }

  if (item.platform === 'youtube' && contextTitle) {
    return `[Video: ${contextTitle}]\n${core}`
  }

  return core
}

/** Parse compact social counts like "1.8K", "63K", "2.1M", or "381" into numbers */
export function parseCompactCount(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined
  const s = raw.trim().replace(/,/g, '')
  if (!s) return undefined
  const m = s.match(/^(\d+(?:\.\d+)?)\s*([KMB])?$/i)
  if (!m) return undefined
  const num = Number(m[1])
  if (!Number.isFinite(num)) return undefined
  const suffix = m[2]?.toUpperCase()
  if (suffix === 'K') return Math.round(num * 1_000)
  if (suffix === 'M') return Math.round(num * 1_000_000)
  if (suffix === 'B') return Math.round(num * 1_000_000_000)
  return Math.round(num)
}
