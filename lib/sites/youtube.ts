import {
  createCollapseBanner,
  ensureStyleTag,
  formatAiFeedbackTitle,
  getSiteActionSignature,
  SITE_ACTION_SIG_ATTR,
  syncBannerExpandedState,
} from './banner'
import {
  parseCompactCount,
  type FeedItem,
  type SiteActionCallbacks,
  type SiteActionDecision,
  type SiteAdapter,
} from './types'
import type { YouTubeCommentCache } from './youtube-api'

const YOUTUBE_BANNER_STYLE_ID = 'tf-youtube-banner-styles'
const YOUTUBE_BANNER_STYLES = `
.tf-yt-banner {
  width: fit-content;
  min-width: min(280px, 100%);
  max-width: min(560px, 100%);
  padding: 6px 12px;
  margin: 4px 0;
  border-radius: 6px;
  font-size: 12px;
  background: rgba(0, 0, 0, 0.03);
  border: 1px solid rgba(0, 0, 0, 0.08);
}

:root[data-tf-page-theme="dark"] .tf-yt-banner {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
}
`

function extractCommentIdFromHref(href: string | null | undefined): string | null {
  if (!href) return null
  try {
    const u = new URL(href, 'https://www.youtube.com')
    return u.searchParams.get('lc')
  } catch {
    return null
  }
}

const MAX_YT_CONTEXT_TITLE_CHARS = 80
const YT_TITLE_SUFFIX_RE = /\s*-\s*YouTube(?:\s+Music)?$/i
const YT_NOTIF_PREFIX_RE = /^\(\d+\)\s*/

/** Extract the current YouTube watch/Shorts video title for comment AI context (capped to 80 chars). */
export function getYouTubeVideoTitle(
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : null,
): string | undefined {
  if (!doc) return undefined
  const domTitle =
    doc.querySelector('ytd-watch-metadata h1 yt-formatted-string')?.textContent?.trim() ||
    doc.querySelector('h1.ytd-watch-metadata')?.textContent?.trim() ||
    doc.querySelector('#title h1 yt-formatted-string')?.textContent?.trim() ||
    doc.querySelector('ytd-reel-video-renderer[is-active] h2.title')?.textContent?.trim() ||
    ''
  if (domTitle) {
    return domTitle.replace(/\s+/g, ' ').slice(0, MAX_YT_CONTEXT_TITLE_CHARS)
  }

  const rawDocTitle = doc.title?.trim() ?? ''
  if (!rawDocTitle) return undefined
  const cleaned = rawDocTitle.replace(YT_NOTIF_PREFIX_RE, '').replace(YT_TITLE_SUFFIX_RE, '').trim()
  if (!cleaned || /^YouTube(?:\s+Music)?$/i.test(cleaned)) return undefined
  return cleaned.replace(/\s+/g, ' ').slice(0, MAX_YT_CONTEXT_TITLE_CHARS)
}

/** Extract a YouTube / YouTube Music comment or reply (`<ytd-comment-view-model>`), enriched with Vista API cache when available */
export function extractYouTubeComment(el: Element, apiCache?: YouTubeCommentCache): FeedItem | null {
  const domText = el.querySelector('#content-text')?.textContent?.trim() ?? ''
  const authorRaw = el.querySelector('#author-text')?.textContent?.trim() ?? ''
  const domHandle = authorRaw.replace(/^@/, '')
  const timeHref = el.querySelector('#published-time-text a')?.getAttribute('href')
  const lcId = extractCommentIdFromHref(timeHref)

  const cached = lcId ? apiCache?.get(lcId) : undefined
  const text = cached?.text || domText
  if (!text) return null

  const authorHandle = cached?.authorHandle || domHandle
  const id = lcId || `yt:${authorHandle}:${text.slice(0, 64)}`
  const origin =
    typeof location !== 'undefined' && location.hostname === 'music.youtube.com'
      ? 'https://music.youtube.com'
      : 'https://www.youtube.com'
  const url = timeHref ? `${origin}${timeHref}` : undefined
  const score = cached?.likeCount ?? parseCompactCount(el.querySelector('#vote-count-middle')?.textContent)
  const contextTitle = getYouTubeVideoTitle(el.ownerDocument)

  return {
    platform: 'youtube',
    id,
    kind: 'comment',
    text,
    url,
    contextTitle,
    author: {
      handle: authorHandle,
      verified: cached?.isVerified ?? false,
    },
    score,
    // Automatically whitelist the user's own comments and the video creator / artist
    skipFilter: cached ? cached.isCurrentUser || cached.isCreator || cached.isArtist : false,
    element: el,
  }
}

function formatDecisionBanner(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks) {
  ensureStyleTag(YOUTUBE_BANNER_STYLE_ID, YOUTUBE_BANNER_STYLES)
  const author = item.author.handle ? `@${item.author.handle}` : undefined
  if (decision.kind === 'ai') {
    const pct = Math.round(decision.score * 100)
    return createCollapseBanner({
      className: 'tf-yt-banner',
      badge: 'AI',
      label: `${decision.topicName} (${pct}%)`,
      author,
      initialExpanded: callbacks.initialExpanded,
      feedbackLabel: 'Wrong',
      feedbackTitle: formatAiFeedbackTitle(decision.topicName),
      onShow: callbacks.onExpand,
      onToggleExpand: callbacks.onToggleExpand,
      onFeedback: callbacks.onFeedback,
    })
  }
  return createCollapseBanner({
    className: 'tf-yt-banner',
    label: `Collapsed · ${decision.ruleName}`,
    author,
    onShow: callbacks.onExpand,
  })
}

function clearYouTubeAction(item: FeedItem): void {
  const prev = item.element.previousElementSibling
  if (prev?.getAttribute('data-tf-yt-banner-for') === item.id) {
    prev.remove()
  }
  item.element.removeAttribute('data-tf-hidden')
  item.element.removeAttribute(SITE_ACTION_SIG_ATTR)
}

function applyYouTubeAction(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks): void {
  const isHide =
    (decision.kind === 'rule' && decision.action === 'hide') ||
    (decision.kind === 'ai' && decision.displayMode === 'hidden')
  const isExpanded = !isHide && Boolean(callbacks.initialExpanded)
  const actionSig = getSiteActionSignature(decision)
  const existingBanner =
    item.element.previousElementSibling?.getAttribute('data-tf-yt-banner-for') === item.id
      ? item.element.previousElementSibling
      : null

  if (
    item.element.getAttribute(SITE_ACTION_SIG_ATTR) === actionSig &&
    (isHide ? !existingBanner : Boolean(existingBanner))
  ) {
    if (isExpanded) item.element.removeAttribute('data-tf-hidden')
    else item.element.setAttribute('data-tf-hidden', '1')
    if (existingBanner) syncBannerExpandedState(existingBanner, isExpanded)
    return
  }

  clearYouTubeAction(item)
  item.element.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
  // Hide only `<ytd-comment-view-model>`, leaving sibling `<ytd-comment-replies-renderer>` intact
  if (!isExpanded) {
    item.element.setAttribute('data-tf-hidden', '1')
  }
  if (!isHide && item.element.parentElement) {
    const banner = formatDecisionBanner(item, decision, callbacks)
    banner.setAttribute('data-tf-yt-banner-for', item.id)
    item.element.parentElement.insertBefore(banner, item.element)
  }
}

const YOUTUBE_SELECTOR = 'ytd-comment-view-model'

export function createYouTubeAdapter(apiCache?: YouTubeCommentCache): SiteAdapter {
  return {
    id: 'youtube',

    observe(onItems) {
      const collectFrom = (root: ParentNode): FeedItem[] => {
        const items: FeedItem[] = []
        if (root instanceof Element && root.matches(YOUTUBE_SELECTOR)) {
          const item = extractYouTubeComment(root, apiCache)
          if (item) items.push(item)
        }
        for (const el of root.querySelectorAll(YOUTUBE_SELECTOR)) {
          const item = extractYouTubeComment(el, apiCache)
          if (item) items.push(item)
        }
        return items
      }

      const initial = collectFrom(document)
      if (initial.length > 0) onItems(initial)

      // Flush synchronously inside the MutationObserver microtask (before browser paint)
      // so newly expanded child replies never flash visible before collapsing.
      const observer = new MutationObserver((mutations) => {
        const candidates = new Set<Element>()
        for (const m of mutations) {
          if (m.target instanceof Element && m.target.closest('[data-tf-yt-banner-for]')) {
            continue
          }
          if (m.type === 'childList') {
            for (const node of m.addedNodes) {
              if (node instanceof Element) {
                if (node.hasAttribute('data-tf-yt-banner-for')) continue
                candidates.add(node)
              } else if (m.target instanceof Element) {
                const host = m.target.closest(YOUTUBE_SELECTOR)
                if (host) candidates.add(host)
              }
            }
          } else if (m.type === 'characterData' && m.target.parentElement) {
            const host = m.target.parentElement.closest(YOUTUBE_SELECTOR)
            if (host) candidates.add(host)
          }
        }
        if (candidates.size === 0) return

        const items: FeedItem[] = []
        const seen = new Set<string>()
        for (const node of candidates) {
          if (!node.isConnected) continue
          const commentHost = node.closest(YOUTUBE_SELECTOR)
          const targets = commentHost ? [commentHost] : [node]
          for (const t of targets) {
            for (const item of collectFrom(t)) {
              if (seen.has(item.id)) continue
              seen.add(item.id)
              items.push(item)
            }
          }
        }
        if (items.length > 0) onItems(items)
      })

      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      }

      return () => {
        observer.disconnect()
      }
    },

    applyAction: applyYouTubeAction,
    clearAction: clearYouTubeAction,
  }
}

export const youtubeAdapter: SiteAdapter = createYouTubeAdapter()
