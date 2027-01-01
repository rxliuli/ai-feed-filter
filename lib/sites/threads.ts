import {
  createCollapseBanner,
  ensureStyleTag,
  formatAiFeedbackTitle,
  getSiteActionSignature,
  PAGE_THEME_ATTR,
  SITE_ACTION_SIG_ATTR,
  syncBannerExpandedState,
} from './banner'
import { type FeedItem, type SiteActionCallbacks, type SiteActionDecision, type SiteAdapter } from './types'

const THREADS_SELECTOR = '[data-pressable-container="true"]'
const POST_HREF_RE = /^\/@([^/]+)\/post\/([^/?#]+)/

const THREADS_BANNER_STYLE_ID = 'tf-threads-banner-styles'
const THREADS_BANNER_STYLES = `
.tf-threads-banner {
  width: 100%;
  padding: 12px 24px;
  border-top: 0.5px solid rgba(0, 0, 0, 0.12);
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-threads-banner {
  border-top-color: rgba(243, 245, 247, 0.15);
}

.tf-threads-banner[data-tf-no-top-border="1"] {
  border-top: none;
}

.tf-threads-banner[data-tf-expanded="1"] {
  padding: 8px 24px 4px;
  font-size: 12px;
}
`

function extractThreadsPostText(el: Element, authorHandle: string): string {
  const parts: string[] = []
  const seen = new Set<string>()

  // Post body spans live inside `span[dir="auto"]` outside links/buttons/time
  for (const span of el.querySelectorAll('span[dir="auto"]')) {
    // Skip nested spans whose parent is already a dir="auto" span we collect
    if (span.parentElement?.closest('span[dir="auto"]')) continue
    // Skip author link, timestamp, and interactive buttons (like/reply/repost counters, Translate)
    if (span.closest('a, time, [role="button"], button')) continue
    const raw = span.textContent?.replace(/\u00a0+/g, ' ').trim() ?? ''
    if (!raw) continue
    // Strip trailing inline "Translate" button text if Threads wraps it inside the same dir="auto" span
    const cleaned = raw.replace(/\s+Translate$/, '').trim()
    if (!cleaned || cleaned === authorHandle || seen.has(cleaned)) continue
    seen.add(cleaned)
    parts.push(cleaned)
  }

  return parts.join('\n').trim()
}

/** Extract a Threads feed post or reply from `[data-pressable-container="true"]` */
export function extractThreadsPost(el: Element): FeedItem | null {
  // Ignore nested pressable containers (e.g. quoted posts inside an outer post)
  if (el.parentElement?.closest(THREADS_SELECTOR)) return null

  let postHref: string | null = null
  let authorHandle = ''
  let postId = ''

  for (const a of el.querySelectorAll('a[href*="/post/"]')) {
    const href = a.getAttribute('href')
    if (!href) continue
    const m = href.match(POST_HREF_RE)
    if (m && m[1] && m[2]) {
      postHref = href
      authorHandle = m[1]
      postId = m[2]
      break
    }
  }

  if (!postId || !authorHandle) return null

  const text = extractThreadsPostText(el, authorHandle)
  const verified = Boolean(el.querySelector('svg[aria-label="Verified"]'))
  const origin =
    typeof location !== 'undefined' && location.hostname.endsWith('threads.net')
      ? 'https://www.threads.net'
      : 'https://www.threads.com'
  const url = `${origin}${postHref}`

  return {
    platform: 'threads',
    id: postId,
    kind: 'post',
    text,
    url,
    author: {
      handle: authorHandle,
      verified,
    },
    element: el,
  }
}

function formatDecisionBanner(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks) {
  ensureStyleTag(THREADS_BANNER_STYLE_ID, THREADS_BANNER_STYLES)
  const author = item.author.handle ? `@${item.author.handle}` : undefined
  if (decision.kind === 'ai') {
    const pct = Math.round(decision.score * 100)
    return createCollapseBanner({
      className: 'tf-threads-banner',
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
    className: 'tf-threads-banner',
    label: `Collapsed · ${decision.ruleName}`,
    author,
    onShow: callbacks.onExpand,
  })
}

/** Cached `borderTopWidth !== '0px'` readings populated in a single read pass before DOM writes. */
const threadsTopBorderCache = new WeakMap<Element, boolean>()

function prepareThreadsActions(items: FeedItem[]): void {
  for (let i = 0; i < items.length; i++) {
    const el = items[i]!.element
    if (!threadsTopBorderCache.has(el) && el.isConnected) {
      threadsTopBorderCache.set(el, getComputedStyle(el).borderTopWidth !== '0px')
    }
  }
}

function clearThreadsAction(item: FeedItem): void {
  const prev = item.element.previousElementSibling
  if (prev?.getAttribute('data-tf-threads-banner-for') === item.id) {
    prev.remove()
  }
  item.element.removeAttribute('data-tf-hidden')
  item.element.removeAttribute(SITE_ACTION_SIG_ATTR)
}

function applyThreadsAction(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks): void {
  const isHide =
    (decision.kind === 'rule' && decision.action === 'hide') ||
    (decision.kind === 'ai' && decision.displayMode === 'hidden')
  const isExpanded = !isHide && Boolean(callbacks.initialExpanded)
  const actionSig = getSiteActionSignature(decision)
  const existingBanner =
    item.element.previousElementSibling?.getAttribute('data-tf-threads-banner-for') === item.id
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

  let hasTopBorder = true
  if (!isHide && item.element.parentElement) {
    const cached = threadsTopBorderCache.get(item.element)
    if (cached !== undefined) {
      hasTopBorder = cached
    } else {
      hasTopBorder = getComputedStyle(item.element).borderTopWidth !== '0px'
      threadsTopBorderCache.set(item.element, hasTopBorder)
    }
  }

  clearThreadsAction(item)
  item.element.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
  if (!isExpanded) {
    item.element.setAttribute('data-tf-hidden', '1')
  }
  if (!isHide && item.element.parentElement) {
    const banner = formatDecisionBanner(item, decision, callbacks)
    banner.setAttribute('data-tf-threads-banner-for', item.id)
    if (!hasTopBorder) {
      banner.setAttribute('data-tf-no-top-border', '1')
    }
    item.element.parentElement.insertBefore(banner, item.element)
  }
}

export const threadsAdapter: SiteAdapter = {
  id: 'threads',

  observe(onItems) {
    const collectFrom = (root: ParentNode): FeedItem[] => {
      const items: FeedItem[] = []
      if (root instanceof Element && root.matches(THREADS_SELECTOR)) {
        const item = extractThreadsPost(root)
        if (item) items.push(item)
      }
      for (const el of root.querySelectorAll(THREADS_SELECTOR)) {
        const item = extractThreadsPost(el)
        if (item) items.push(item)
      }
      return items
    }

    const initial = collectFrom(document)
    if (initial.length > 0) onItems(initial)

    const observer = new MutationObserver((mutations) => {
      const candidates = new Set<Element>()
      for (const m of mutations) {
        if (m.target instanceof Element && m.target.closest('[data-tf-threads-banner-for]')) {
          continue
        }
        for (const node of m.addedNodes) {
          if (!(node instanceof Element)) continue
          if (node.hasAttribute('data-tf-threads-banner-for')) continue
          candidates.add(node)
        }
      }
      if (candidates.size === 0) return

      const items: FeedItem[] = []
      const seen = new Set<string>()
      for (const node of candidates) {
        if (!node.isConnected) continue
        const host = node.closest(THREADS_SELECTOR)
        const targets = host ? [host] : [node]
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
      observer.observe(document.body, { childList: true, subtree: true })
    }

    return () => observer.disconnect()
  },

  prepareActions: prepareThreadsActions,
  applyAction: applyThreadsAction,
  clearAction: clearThreadsAction,
}
