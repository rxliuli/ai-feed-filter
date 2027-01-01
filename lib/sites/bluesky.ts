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
import type { BlueskyPostCache } from './bluesky-api'

const BLUESKY_BANNER_STYLE_ID = 'tf-bluesky-banner-styles'
const BLUESKY_BANNER_STYLES = `
.tf-bsky-banner {
  width: 100%;
  padding: 10px 16px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
}

:root[data-tf-page-theme="dark"] .tf-bsky-banner {
  border-top-color: rgba(255, 255, 255, 0.12);
}

.tf-bsky-banner[data-tf-no-top-border="1"] {
  border-top: none;
}

.tf-bsky-banner[data-tf-expanded="1"] {
  padding: 8px 16px 4px;
  font-size: 12px;
}
`

const BLUESKY_SELECTOR = '[data-testid^="feedItem-by-"], [data-testid^="postThreadItem-by-"]'

/** Extract a Bluesky feed post or thread reply, enriched with Vista AT Protocol API cache when available */
export function extractBlueskyItem(el: Element, apiCache?: BlueskyPostCache): FeedItem | null {
  const testId = el.getAttribute('data-testid') ?? ''
  const isThread = testId.startsWith('postThreadItem-by-')
  const authorHandle = testId.replace(/^(?:feedItem-by-|postThreadItem-by-)/, '').trim()
  if (!authorHandle) return null

  const postLink = el.querySelector('a[href*="/post/"]')?.getAttribute('href')
  const rkey = postLink?.match(/\/post\/([^/?#]+)/)?.[1]
  const domText = el.querySelector('[data-testid="postText"]')?.textContent?.trim() ?? ''
  const id = rkey ? `${authorHandle}/${rkey}` : `bsky:${authorHandle}:${domText.slice(0, 64)}`

  const cached = rkey ? apiCache?.get(id) : undefined
  const text = cached?.text || domText
  if (!text) return null

  const url = cached?.url ?? (postLink ? `https://bsky.app${postLink}` : undefined)
  const score = cached?.likeCount ?? parseCompactCount(el.querySelector('[data-testid="likeCount"]')?.textContent)

  return {
    platform: 'bluesky',
    id,
    kind: isThread ? 'comment' : 'post',
    text,
    url,
    lang: cached?.lang,
    author: {
      handle: authorHandle,
      name: cached?.authorName,
    },
    score,
    // Automatically whitelist accounts the user follows
    skipFilter: cached?.isFollowing ?? false,
    element: el,
  }
}

function formatDecisionBanner(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks) {
  ensureStyleTag(BLUESKY_BANNER_STYLE_ID, BLUESKY_BANNER_STYLES)
  const author = item.author.handle ? `@${item.author.handle}` : undefined
  if (decision.kind === 'ai') {
    const pct = Math.round(decision.score * 100)
    return createCollapseBanner({
      className: 'tf-bsky-banner',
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
    className: 'tf-bsky-banner',
    label: `Collapsed · ${decision.ruleName}`,
    author,
    onShow: callbacks.onExpand,
  })
}

function clearBlueskyAction(item: FeedItem): void {
  const prev = item.element.previousElementSibling
  if (prev?.getAttribute('data-tf-bsky-banner-for') === item.id) {
    prev.remove()
  }
  item.element.removeAttribute('data-tf-hidden')
  item.element.removeAttribute(SITE_ACTION_SIG_ATTR)
}

function applyBlueskyAction(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks): void {
  const isHide =
    (decision.kind === 'rule' && decision.action === 'hide') ||
    (decision.kind === 'ai' && decision.displayMode === 'hidden')
  const isExpanded = !isHide && Boolean(callbacks.initialExpanded)
  const actionSig = getSiteActionSignature(decision)
  const existingBanner =
    item.element.previousElementSibling?.getAttribute('data-tf-bsky-banner-for') === item.id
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

  clearBlueskyAction(item)
  item.element.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
  if (!isExpanded) {
    item.element.setAttribute('data-tf-hidden', '1')
  }
  if (!isHide && item.element.parentElement) {
    const banner = formatDecisionBanner(item, decision, callbacks)
    banner.setAttribute('data-tf-bsky-banner-for', item.id)
    // Skip top divider on the very first feed item so it doesn't double up with the header/tab bar border
    if (!item.element.previousElementSibling && !item.element.parentElement.previousElementSibling) {
      banner.setAttribute('data-tf-no-top-border', '1')
    }
    item.element.parentElement.insertBefore(banner, item.element)
  }
}

export function createBlueskyAdapter(apiCache?: BlueskyPostCache): SiteAdapter {
  return {
    id: 'bluesky',

    observe(onItems) {
      const collectFrom = (root: ParentNode): FeedItem[] => {
        const items: FeedItem[] = []
        if (root instanceof Element && root.matches(BLUESKY_SELECTOR)) {
          const item = extractBlueskyItem(root, apiCache)
          if (item) items.push(item)
        }
        for (const el of root.querySelectorAll(BLUESKY_SELECTOR)) {
          const item = extractBlueskyItem(el, apiCache)
          if (item) items.push(item)
        }
        return items
      }

      const initial = collectFrom(document)
      if (initial.length > 0) onItems(initial)

      const observer = new MutationObserver((mutations) => {
        const candidates = new Set<Element>()
        for (const m of mutations) {
          if (m.target instanceof Element && m.target.closest('[data-tf-bsky-banner-for]')) {
            continue
          }
          for (const node of m.addedNodes) {
            if (!(node instanceof Element)) continue
            if (node.hasAttribute('data-tf-bsky-banner-for')) continue
            candidates.add(node)
          }
        }
        if (candidates.size === 0) return

        const items: FeedItem[] = []
        const seen = new Set<string>()
        for (const node of candidates) {
          if (!node.isConnected) continue
          const host = node.closest(BLUESKY_SELECTOR)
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

      return () => {
        observer.disconnect()
      }
    },

    applyAction: applyBlueskyAction,
    clearAction: clearBlueskyAction,
  }
}

export const blueskyAdapter: SiteAdapter = createBlueskyAdapter()
