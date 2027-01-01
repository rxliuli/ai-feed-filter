import type { ActivePlatformId } from '@/lib/sites/types'
import { extractHnComment, extractHnSubmission } from '@/lib/sites/hackernews'
import {
  BUILTIN_ASK_AI_SAMPLES,
  feedItemToSample,
  getRecentPlatformSamples,
  saveRecentPlatformSamples,
  type AskAiSample,
} from './samples'

const DEFAULT_MULTIPAGE_TIMEOUT_MS = 8_000
const HN_LISTING_PATHS = new Set(['/news', '/newest', '/front', '/show', '/ask', '/best', '/active', '/shownew'])

export type SampleOrigin = 'live_and_multipage' | 'multipage' | 'live' | 'recent_cache' | 'builtin'

export interface CollectedSamplesResult {
  platform: ActivePlatformId
  samples: AskAiSample[]
  origin: SampleOrigin
  liveCount: number
  multipageCount: number
  pagesFetched: number[]
  listing?: string
  totalCount: number
  warning?: string
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim()
}

/**
 * Pure-JS fallback parser for Hacker News submission HTML (used when DOMParser is unavailable,
 * e.g. Node unit tests or Service Worker environments).
 */
function parseHnHtmlFallback(html: string): AskAiSample[] {
  const samples: AskAiSample[] = []
  const rowRegex = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi
  const allRows = Array.from(html.matchAll(rowRegex))
  const submissionRows = allRows.filter((m) => {
    const attrs = m[1] ?? ''
    const classMatch = attrs.match(/\bclass=["']([^"']*)["']/i)
    const classes = classMatch?.[1] ?? ''
    return /\bathing\b/.test(classes) && !/\bcomtr\b/.test(classes)
  })

  for (let i = 0; i < submissionRows.length; i++) {
    const match = submissionRows[i]!
    const attrs = match[1] ?? ''
    const idMatch = attrs.match(/\bid=["']([^"']+)["']/i)
    const id = idMatch?.[1]?.trim()
    const rowHtml = match[2] ?? ''
    if (!id) continue

    const titleLineMatch = rowHtml.match(
      /class=["'][^"']*\btitleline\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i,
    )
    if (!titleLineMatch) continue

    const rawHref = decodeHtmlEntities(titleLineMatch[1] ?? '').trim()
    const title = stripHtmlTags(titleLineMatch[2] ?? '')
    if (!title) continue

    const url = rawHref
      ? rawHref.startsWith('http://') || rawHref.startsWith('https://')
        ? rawHref
        : `https://news.ycombinator.com/${rawHref.replace(/^\/+/, '')}`
      : undefined
    const domainMatch = rowHtml.match(/class=["'][^"']*\bsitestr\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)
    const domain = domainMatch ? stripHtmlTags(domainMatch[1] ?? '') || undefined : undefined

    // Inspect the segment immediately following this row up to the next `tr.athing` for subtext score & author
    const afterRowStart = (match.index ?? 0) + match[0].length
    const nextRowStart = submissionRows[i + 1]?.index ?? Math.min(html.length, afterRowStart + 2500)
    const subSegment = html.slice(afterRowStart, Math.min(nextRowStart, afterRowStart + 2500))

    const scoreMatch = subSegment.match(/class=["'][^"']*\bscore\b[^"']*["'][^>]*>(\d+)/i)
    const score = scoreMatch ? Number(scoreMatch[1]) : undefined
    const authorMatch =
      subSegment.match(/class=["'][^"']*\bhnuser\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ??
      subSegment.match(/<a\b[^>]*href=["']user\?id=[^"']+["'][^>]*>([\s\S]*?)<\/a>/i)
    const author = authorMatch ? stripHtmlTags(authorMatch[1] ?? '') : ''

    samples.push(
      feedItemToSample({
        platform: 'hackernews',
        id,
        kind: 'post',
        title,
        text: title,
        url,
        domain,
        author: { handle: author },
        score,
      }),
    )
  }

  return samples
}

/**
 * Parse a Hacker News HTML page into AskAiSample entries.
 * Uses native DOMParser + extractHnSubmission/extractHnComment in browser contexts,
 * with a deterministic regex parser fallback in Node/Service Worker environments.
 */
export function parseHnHtmlSamples(html: string): AskAiSample[] {
  if (!html.trim()) return []
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      const samples: AskAiSample[] = []
      const submissions = doc.querySelectorAll('tr.athing.submission, tr.athing[id]')
      for (const tr of submissions) {
        if (tr.classList.contains('comtr')) continue
        const item = extractHnSubmission(tr)
        if (item) samples.push(feedItemToSample(item))
      }
      if (samples.length === 0) {
        const comments = doc.querySelectorAll('tr.athing.comtr')
        for (const tr of comments) {
          const item = extractHnComment(tr)
          if (item) samples.push(feedItemToSample(item))
        }
      }
      if (samples.length > 0) return samples
    } catch {
      // Fall through to pure fallback parser
    }
  }
  return parseHnHtmlFallback(html)
}

export function resolveHnListingPath(activeUrl?: string): string {
  if (!activeUrl) return '/news'
  try {
    const parsed = new URL(activeUrl)
    if (parsed.hostname.toLowerCase() !== 'news.ycombinator.com') return '/news'
    const normalized = parsed.pathname.replace(/\/+$/, '') || '/news'
    if (normalized === '' || normalized === '/') return '/news'
    if (HN_LISTING_PATHS.has(normalized)) return normalized
  } catch {
    // Ignore malformed URL
  }
  return '/news'
}

export async function fetchHackerNewsMultiPageSamples(opts: {
  pages?: number
  activeUrl?: string
  fetchFn?: typeof fetch
  timeoutMs?: number
}): Promise<{ samples: AskAiSample[]; pagesFetched: number[]; listing: string; warning?: string }> {
  const pageCount = Math.max(1, Math.min(5, Math.floor(opts.pages ?? 3)))
  const listing = resolveHnListingPath(opts.activeUrl)
  const doFetch = opts.fetchFn ?? fetch
  const timeoutMs = opts.timeoutMs ?? DEFAULT_MULTIPAGE_TIMEOUT_MS

  const dedup = new Map<string, AskAiSample>()
  const pagesFetched: number[] = []
  let warning: string | undefined

  for (let p = 1; p <= pageCount; p++) {
    const url = `https://news.ycombinator.com${listing}?p=${p}`
    try {
      const res = await doFetch(url, {
        credentials: 'omit',
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) {
        warning = `HN page ${p} returned HTTP ${res.status}`
        if (res.status === 429 || res.status === 503) break
        continue
      }
      const html = await res.text()
      const parsed = parseHnHtmlSamples(html)
      if (parsed.length === 0) {
        if (p === 1) warning = 'No submissions parsed from Hacker News HTML'
        break
      }
      pagesFetched.push(p)
      for (const sample of parsed) {
        if (!dedup.has(sample.id)) dedup.set(sample.id, sample)
      }
    } catch (err) {
      warning = err instanceof Error ? err.message : `Failed to fetch HN page ${p}`
      break
    }
  }

  return {
    samples: Array.from(dedup.values()),
    pagesFetched,
    listing,
    ...(warning ? { warning } : {}),
  }
}

export function parseRedditJsonSamples(json: unknown): { samples: AskAiSample[]; after: string | null } {
  if (!json || typeof json !== 'object') return { samples: [], after: null }
  const data = (json as { data?: { children?: unknown[]; after?: unknown } }).data
  const children = Array.isArray(data?.children) ? data.children : []
  const after = typeof data?.after === 'string' && data.after.trim() ? data.after.trim() : null

  const samples: AskAiSample[] = []
  for (const child of children) {
    if (!child || typeof child !== 'object') continue
    const entry = child as { kind?: string; data?: Record<string, unknown> }
    const d = entry.data
    if (!d || typeof d !== 'object') continue

    const id = typeof d.name === 'string' ? d.name : typeof d.id === 'string' ? `t3_${d.id}` : ''
    if (!id) continue
    const title = typeof d.title === 'string' ? d.title.trim() : undefined
    const selftext = typeof d.selftext === 'string' ? d.selftext.trim() : ''
    const body = typeof d.body === 'string' ? d.body.trim() : ''
    const text = selftext || body || title || ''
    if (!title && !text) continue

    const subreddit =
      typeof d.subreddit_name_prefixed === 'string'
        ? d.subreddit_name_prefixed
        : typeof d.subreddit === 'string'
          ? `r/${d.subreddit}`
          : undefined
    const domain = typeof d.domain === 'string' && d.domain.trim() ? d.domain.trim() : undefined
    const url =
      typeof d.url === 'string' && d.url.trim()
        ? d.url.trim()
        : typeof d.permalink === 'string'
          ? `https://www.reddit.com${d.permalink}`
          : undefined
    const author = typeof d.author === 'string' ? d.author.trim() : ''
    const score = typeof d.score === 'number' && Number.isFinite(d.score) ? d.score : undefined
    const isPromoted = Boolean(d.promoted || d.is_promoted)

    samples.push(
      feedItemToSample({
        platform: 'reddit',
        id,
        kind: entry.kind === 't1' ? 'comment' : 'post',
        title,
        text,
        url,
        domain,
        community: subreddit,
        author: { handle: author },
        score,
        isPromoted,
      }),
    )
  }

  return { samples, after }
}

export function resolveRedditListingPath(activeUrl?: string): string {
  if (!activeUrl) return '/r/popular'
  try {
    const parsed = new URL(activeUrl)
    const host = parsed.hostname.toLowerCase()
    if (host !== 'reddit.com' && !host.endsWith('.reddit.com')) return '/r/popular'
    const subMatch = parsed.pathname.match(/^\/(r\/[A-Za-z0-9_]+)/)
    if (subMatch?.[1]) return `/${subMatch[1]}`
  } catch {
    // Ignore malformed URL
  }
  return '/r/popular'
}

export async function fetchRedditMultiPageSamples(opts: {
  pages?: number
  activeUrl?: string
  fetchFn?: typeof fetch
  timeoutMs?: number
}): Promise<{ samples: AskAiSample[]; pagesFetched: number[]; listing: string; warning?: string }> {
  const pageCount = Math.max(1, Math.min(4, Math.floor(opts.pages ?? 2)))
  const listing = resolveRedditListingPath(opts.activeUrl)
  const doFetch = opts.fetchFn ?? fetch
  const timeoutMs = opts.timeoutMs ?? DEFAULT_MULTIPAGE_TIMEOUT_MS

  const dedup = new Map<string, AskAiSample>()
  const pagesFetched: number[] = []
  let after: string | null = null
  let warning: string | undefined

  for (let p = 1; p <= pageCount; p++) {
    const qs = new URLSearchParams({ limit: '40', raw_json: '1' })
    if (after) qs.set('after', after)
    const url = `https://www.reddit.com${listing}.json?${qs.toString()}`
    try {
      const res = await doFetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) {
        warning = `Reddit page ${p} returned HTTP ${res.status}`
        break
      }
      const json = await res.json().catch(() => null)
      const parsed = parseRedditJsonSamples(json)
      if (parsed.samples.length === 0) break
      pagesFetched.push(p)
      for (const s of parsed.samples) {
        if (!dedup.has(s.id)) dedup.set(s.id, s)
      }
      after = parsed.after
      if (!after) break
    } catch (err) {
      warning = err instanceof Error ? err.message : `Failed to fetch Reddit page ${p}`
      break
    }
  }

  return {
    samples: Array.from(dedup.values()),
    pagesFetched,
    listing,
    ...(warning ? { warning } : {}),
  }
}

export async function collectPlatformSamples(opts: {
  platform: ActivePlatformId
  pages?: number
  source?: 'auto' | 'active_tab' | 'multipage' | 'builtin'
  limit?: number
  activeUrl?: string
  getLiveSamples?: (platform: ActivePlatformId) => Promise<AskAiSample[]>
  getRecentSamples?: (platform: ActivePlatformId) => Promise<AskAiSample[]>
  saveRecentSamples?: (platform: ActivePlatformId, samples: AskAiSample[]) => Promise<void>
  fetchFn?: typeof fetch
}): Promise<CollectedSamplesResult> {
  const { platform } = opts
  const source = opts.source ?? 'auto'
  const limit = Math.max(10, Math.min(150, Math.floor(opts.limit ?? 100)))
  const pages = Math.max(1, Math.min(5, Math.floor(opts.pages ?? 3)))

  if (source === 'builtin') {
    const builtin = BUILTIN_ASK_AI_SAMPLES[platform].slice(0, limit)
    return {
      platform,
      samples: builtin,
      origin: 'builtin',
      liveCount: 0,
      multipageCount: 0,
      pagesFetched: [],
      totalCount: builtin.length,
    }
  }

  const dedup = new Map<string, AskAiSample>()
  let liveCount = 0
  let multipageCount = 0
  let pagesFetched: number[] = []
  let listing: string | undefined
  let warning: string | undefined

  if (source === 'auto' || source === 'active_tab') {
    try {
      const live = (await opts.getLiveSamples?.(platform)) ?? []
      for (const s of live) {
        if (!dedup.has(s.id)) {
          dedup.set(s.id, s)
          liveCount++
        }
      }
    } catch {
      // Non-fatal: tab may not be open on this platform
    }
  }

  if ((source === 'auto' || source === 'multipage') && (platform === 'hackernews' || platform === 'reddit')) {
    const multi =
      platform === 'hackernews'
        ? await fetchHackerNewsMultiPageSamples({
            pages,
            activeUrl: opts.activeUrl,
            fetchFn: opts.fetchFn,
          })
        : await fetchRedditMultiPageSamples({
            pages,
            activeUrl: opts.activeUrl,
            fetchFn: opts.fetchFn,
          })

    pagesFetched = multi.pagesFetched
    listing = multi.listing
    if (multi.warning) warning = multi.warning

    for (const s of multi.samples) {
      if (!dedup.has(s.id)) {
        dedup.set(s.id, s)
        multipageCount++
      }
    }
  }

  // Merge recent cached samples if we still want fuller coverage and didn't explicitly ask only for multipage
  if (dedup.size < limit && source !== 'multipage') {
    try {
      const recent = await (opts.getRecentSamples ?? getRecentPlatformSamples)(platform)
      for (const s of recent) {
        if (dedup.size >= limit) break
        if (!dedup.has(s.id)) dedup.set(s.id, s)
      }
    } catch {
      // Non-fatal
    }
  }

  const realSamples = Array.from(dedup.values()).slice(0, limit)
  if (realSamples.length > 0) {
    // Persist freshly gathered real samples back to recent cache for dry-run reuse
    await (opts.saveRecentSamples ?? saveRecentPlatformSamples)(platform, realSamples).catch(() => {})
    let origin: SampleOrigin
    if (liveCount > 0 && multipageCount > 0) origin = 'live_and_multipage'
    else if (multipageCount > 0) origin = 'multipage'
    else if (liveCount > 0) origin = 'live'
    else origin = 'recent_cache'

    return {
      platform,
      samples: realSamples,
      origin,
      liveCount,
      multipageCount,
      pagesFetched,
      ...(listing ? { listing } : {}),
      totalCount: realSamples.length,
      ...(warning ? { warning } : {}),
    }
  }

  const builtin = BUILTIN_ASK_AI_SAMPLES[platform].slice(0, limit)
  return {
    platform,
    samples: builtin,
    origin: 'builtin',
    liveCount: 0,
    multipageCount: 0,
    pagesFetched: [],
    totalCount: builtin.length,
    ...(warning ? { warning } : {}),
  }
}
