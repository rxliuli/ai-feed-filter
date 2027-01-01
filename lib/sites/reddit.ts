import {
  createCollapseBanner,
  ensureStyleTag,
  formatAiFeedbackTitle,
  getSiteActionSignature,
  SITE_ACTION_SIG_ATTR,
  syncBannerExpandedState,
} from './banner'
import type { FeedItem, SiteActionCallbacks, SiteActionDecision, SiteAdapter } from './types'

function parseScore(val: string | null | undefined): number | undefined {
  if (!val) return undefined
  const n = Number(val)
  return Number.isFinite(n) ? n : undefined
}

/** Normalize subreddit name: strip leading `r/` and lowercase (matches `user.screen_name` without `@`) */
function normalizeSubreddit(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined
  const cleaned = raw.trim().replace(/^r\//i, '').toLowerCase()
  return cleaned || undefined
}

/** Resolve surrounding subreddit & parent thread title on Reddit comment pages for AI context. */
function getRedditPageContext(doc: Document | null | undefined): { community?: string; contextTitle?: string } {
  if (!doc) return {}
  const shredditPost = doc.querySelector('shreddit-post')
  const oldLink = !shredditPost ? doc.querySelector('.thing.link') : null

  const pathMatch = typeof location !== 'undefined' ? location.pathname.match(/^\/r\/([^/]+)/i) : null
  const community = normalizeSubreddit(
    shredditPost?.getAttribute('subreddit-name') ??
      shredditPost?.getAttribute('subreddit-prefixed-name') ??
      oldLink?.getAttribute('data-subreddit') ??
      oldLink?.getAttribute('data-subreddit-prefixed') ??
      pathMatch?.[1],
  )
  const rawTitle =
    shredditPost?.getAttribute('post-title')?.trim() ||
    shredditPost?.querySelector('[slot="title"]')?.textContent?.trim() ||
    oldLink?.querySelector('a.title')?.textContent?.trim() ||
    ''
  const contextTitle = rawTitle ? rawTitle.replace(/\s+/g, ' ').slice(0, 80) : undefined
  return { community, contextTitle }
}

/** Extract a modern Shreddit post (`<shreddit-post>` or `<shreddit-ad-post>`) */
export function extractShredditPost(el: Element): FeedItem | null {
  const isAd = el.tagName.toLowerCase() === 'shreddit-ad-post' || el.hasAttribute('promoted')
  const id = el.getAttribute('id')?.trim() || (isAd ? el.getAttribute('post-id')?.trim() : undefined)
  if (!id) return null

  const title = el.getAttribute('post-title')?.trim() || el.querySelector('[slot="title"]')?.textContent?.trim() || ''
  const body = el.querySelector('[slot="text-body"]')?.textContent?.trim() || ''
  if (!title && !body && !isAd) return null

  const author = el.getAttribute('author')?.trim() ?? ''
  const community = normalizeSubreddit(el.getAttribute('subreddit-name') ?? el.getAttribute('subreddit-prefixed-name'))
  const domain = el.getAttribute('domain')?.trim() || undefined
  const contentHref = el.getAttribute('content-href')?.trim()
  const permalink = el.getAttribute('permalink')?.trim()
  const url = contentHref || (permalink ? `https://www.reddit.com${permalink}` : undefined)
  const score = parseScore(el.getAttribute('score'))

  return {
    platform: 'reddit',
    id,
    kind: 'post',
    title: title || undefined,
    text: body || title,
    url,
    domain,
    community,
    author: { handle: author },
    score,
    isPromoted: isAd,
    element: el,
  }
}

function findOwnCommentSlot(el: Element): Element | null {
  const direct = el.querySelector(':scope > [slot="comment"]')
  if (direct) return direct
  for (const candidate of el.querySelectorAll('[slot="comment"]')) {
    if (candidate.closest('shreddit-comment') === el) return candidate
  }
  return null
}

/** Extract a modern Shreddit comment (`<shreddit-comment>`) */
export function extractShredditComment(el: Element): FeedItem | null {
  const id = el.getAttribute('thingid')?.trim()
  if (!id) return null

  const commentSlot = findOwnCommentSlot(el)
  const text = commentSlot?.textContent?.trim() ?? ''
  if (!text) return null

  const author = el.getAttribute('author')?.trim() ?? ''
  const score = parseScore(el.getAttribute('score'))
  const { community, contextTitle } = getRedditPageContext(el.ownerDocument)

  return {
    platform: 'reddit',
    id,
    kind: 'comment',
    text,
    community,
    contextTitle,
    author: { handle: author },
    score,
    element: el,
  }
}

/** Extract an Old Reddit post (`.thing.link`) */
export function extractOldRedditPost(el: Element): FeedItem | null {
  const id = el.getAttribute('data-fullname')?.trim()
  if (!id) return null
  const titleEl = el.querySelector('a.title')
  const title = titleEl?.textContent?.trim() ?? ''
  if (!title) return null

  const author = el.getAttribute('data-author')?.trim() ?? ''
  const community = normalizeSubreddit(el.getAttribute('data-subreddit') ?? el.getAttribute('data-subreddit-prefixed'))
  const domain = el.getAttribute('data-domain')?.trim() || undefined
  const url = titleEl?.getAttribute('href') ?? undefined
  const score = parseScore(el.getAttribute('data-score'))
  const isPromoted = el.classList.contains('promoted')

  return {
    platform: 'reddit',
    id,
    kind: 'post',
    title,
    text: title,
    url,
    domain,
    community,
    author: { handle: author },
    score,
    isPromoted,
    element: el,
  }
}

/** Extract an Old Reddit comment (`.thing.comment`) */
export function extractOldRedditComment(el: Element): FeedItem | null {
  const id = el.getAttribute('data-fullname')?.trim()
  if (!id) return null
  const body = el.querySelector(':scope > .entry .usertext-body .md')
  const text = body?.textContent?.trim() ?? ''
  if (!text) return null

  const author = el.getAttribute('data-author')?.trim() ?? ''
  const { community, contextTitle } = getRedditPageContext(el.ownerDocument)
  return {
    platform: 'reddit',
    id,
    kind: 'comment',
    text,
    community,
    contextTitle,
    author: { handle: author },
    element: el,
  }
}

function getPostContainer(el: Element): Element {
  // Modern Reddit wraps `<shreddit-post>` inside `<article>` in feed lists (including page-2 `<faceplate-batch>`).
  // Collapsing/hiding the Light DOM `<article>` avoids any Shadow DOM boundary issues.
  const parent = el.parentElement
  if (parent && parent.tagName === 'ARTICLE') return parent
  return el
}

function getCommentBodyTarget(el: Element): Element | null {
  if (el.tagName.toLowerCase() === 'shreddit-comment') {
    return findOwnCommentSlot(el)
  }
  return el.querySelector(':scope > .entry .usertext-body')
}

const REDDIT_BANNER_STYLE_ID = 'tf-reddit-banner-styles'
const REDDIT_BANNER_STYLES = `
/* Modern Shreddit feed: relies on Reddit's own <hr> dividers between posts (no extra border) */
.tf-reddit-banner {
  width: 100%;
  padding: 10px 16px;
}

.tf-reddit-banner[data-tf-expanded="1"] {
  padding: 8px 16px 4px;
  font-size: 12px;
}

/* Old Reddit & comment bodies: compact bounded row */
.tf-oldreddit-banner {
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

:root[data-tf-page-theme="dark"] .tf-oldreddit-banner {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
}
`

function formatDecisionBanner(
  item: FeedItem,
  decision: SiteActionDecision,
  callbacks: SiteActionCallbacks,
  className: 'tf-reddit-banner' | 'tf-oldreddit-banner',
) {
  ensureStyleTag(REDDIT_BANNER_STYLE_ID, REDDIT_BANNER_STYLES)
  const author = item.author.handle ? `u/${item.author.handle}` : undefined
  if (decision.kind === 'ai') {
    const pct = Math.round(decision.score * 100)
    return createCollapseBanner({
      className,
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
    className,
    label: `Collapsed · ${decision.ruleName}`,
    author,
    onShow: callbacks.onExpand,
  })
}

function clearRedditAction(item: FeedItem): void {
  if (item.kind === 'post') {
    const container = getPostContainer(item.element)
    const prev = container.previousElementSibling
    if (prev?.getAttribute('data-tf-reddit-banner-for') === item.id) {
      prev.remove()
    }
    container.removeAttribute('data-tf-hidden')
    container.removeAttribute(SITE_ACTION_SIG_ATTR)
    return
  }

  const target = getCommentBodyTarget(item.element)
  if (target) {
    const prev = target.previousElementSibling
    if (prev?.getAttribute('data-tf-reddit-banner-for') === item.id) {
      prev.remove()
    }
    target.removeAttribute('data-tf-hidden')
    target.removeAttribute(SITE_ACTION_SIG_ATTR)
  }
}

function applyRedditAction(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks): void {
  const isHide =
    (decision.kind === 'rule' && decision.action === 'hide') ||
    (decision.kind === 'ai' && decision.displayMode === 'hidden')
  const isExpanded = !isHide && Boolean(callbacks.initialExpanded)
  const actionSig = getSiteActionSignature(decision)

  if (item.kind === 'post') {
    const container = getPostContainer(item.element)
    const existingBanner =
      container.previousElementSibling?.getAttribute('data-tf-reddit-banner-for') === item.id
        ? container.previousElementSibling
        : null
    if (
      container.getAttribute(SITE_ACTION_SIG_ATTR) === actionSig &&
      (isHide ? !existingBanner : Boolean(existingBanner))
    ) {
      if (isExpanded) container.removeAttribute('data-tf-hidden')
      else container.setAttribute('data-tf-hidden', '1')
      if (existingBanner) syncBannerExpandedState(existingBanner, isExpanded)
      return
    }
    clearRedditAction(item)
    const isModernFeed = item.element.tagName.toLowerCase().startsWith('shreddit-')
    if (!isExpanded) {
      container.setAttribute('data-tf-hidden', '1')
    }
    container.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
    if (!isHide && container.parentElement) {
      const banner = formatDecisionBanner(
        item,
        decision,
        callbacks,
        isModernFeed ? 'tf-reddit-banner' : 'tf-oldreddit-banner',
      )
      banner.setAttribute('data-tf-reddit-banner-for', item.id)
      container.parentElement.insertBefore(banner, container)
    }
    return
  }

  // Comment: collapse/hide ONLY the comment body slot so nested child `<shreddit-comment>` replies stay visible
  const target = getCommentBodyTarget(item.element)
  if (!target) return
  const existingBanner =
    target.previousElementSibling?.getAttribute('data-tf-reddit-banner-for') === item.id
      ? target.previousElementSibling
      : null
  if (target.getAttribute(SITE_ACTION_SIG_ATTR) === actionSig && (isHide ? !existingBanner : Boolean(existingBanner))) {
    if (isExpanded) target.removeAttribute('data-tf-hidden')
    else target.setAttribute('data-tf-hidden', '1')
    if (existingBanner) syncBannerExpandedState(existingBanner, isExpanded)
    return
  }
  clearRedditAction(item)
  if (!isExpanded) {
    target.setAttribute('data-tf-hidden', '1')
  }
  target.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
  if (!isHide && target.parentElement) {
    const banner = formatDecisionBanner(item, decision, callbacks, 'tf-oldreddit-banner')
    banner.setAttribute('data-tf-reddit-banner-for', item.id)
    target.parentElement.insertBefore(banner, target)
  }
}

const REDDIT_SELECTOR = 'shreddit-post, shreddit-ad-post, shreddit-comment, .thing.link, .thing.comment'

function extractRedditNode(el: Element): FeedItem | null {
  const tag = el.tagName.toLowerCase()
  if (tag === 'shreddit-post' || tag === 'shreddit-ad-post') return extractShredditPost(el)
  if (tag === 'shreddit-comment') return extractShredditComment(el)
  if (el.classList.contains('link')) return extractOldRedditPost(el)
  if (el.classList.contains('comment')) return extractOldRedditComment(el)
  return null
}

export const redditAdapter: SiteAdapter = {
  id: 'reddit',

  observe(onItems) {
    const collectFrom = (root: ParentNode): FeedItem[] => {
      const items: FeedItem[] = []
      if (root instanceof Element && root.matches(REDDIT_SELECTOR)) {
        const item = extractRedditNode(root)
        if (item) items.push(item)
      }
      for (const el of root.querySelectorAll(REDDIT_SELECTOR)) {
        const item = extractRedditNode(el)
        if (item) items.push(item)
      }
      return items
    }

    const initial = collectFrom(document)
    if (initial.length > 0) onItems(initial)

    const REDDIT_OWN_NODE_SELECTOR = '[data-tf-reddit-banner-for]'

    const observer = new MutationObserver((mutations) => {
      const subtreeCandidates = new Set<Element>()
      const hostOnlyCandidates = new Set<Element>()
      for (const m of mutations) {
        if (m.target instanceof Element && m.target.closest(REDDIT_OWN_NODE_SELECTOR)) continue
        for (const node of m.addedNodes) {
          if (node instanceof Element) {
            if (node.hasAttribute('data-tf-reddit-banner-for')) continue
            subtreeCandidates.add(node)
          } else if (m.target instanceof Element) {
            // Non-Element (e.g. Text node) streamed inside an existing post/comment slot
            const host = m.target.closest(REDDIT_SELECTOR)
            if (host) hostOnlyCandidates.add(host)
          }
        }
      }
      if (subtreeCandidates.size === 0 && hostOnlyCandidates.size === 0) return

      const items: FeedItem[] = []
      const seen = new Set<string>()
      const pushItem = (item: FeedItem | null) => {
        if (!item || seen.has(item.id)) return
        seen.add(item.id)
        items.push(item)
      }

      for (const node of subtreeCandidates) {
        if (!node.isConnected) continue
        for (const item of collectFrom(node)) {
          pushItem(item)
        }
        // When an internal child (e.g. `[slot="comment"]` or `[slot="text-body"]`) is inserted
        // inside an existing post/comment, re-extract ONLY that enclosing host instead of walking
        // all nested `<shreddit-comment>` descendants.
        if (!node.matches(REDDIT_SELECTOR)) {
          const host = node.closest(REDDIT_SELECTOR)
          if (host) pushItem(extractRedditNode(host))
        }
      }

      for (const host of hostOnlyCandidates) {
        if (!host.isConnected) continue
        pushItem(extractRedditNode(host))
      }

      if (items.length > 0) onItems(items)
    })

    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true })
    }

    return () => {
      observer.disconnect()
    }
  },

  applyAction: applyRedditAction,
  clearAction: clearRedditAction,
}
