import {
  createCollapseBanner,
  ensureStyleTag,
  formatAiFeedbackTitle,
  getSiteActionSignature,
  PAGE_THEME_ATTR,
  SITE_ACTION_SIG_ATTR,
  syncBannerExpandedState,
} from './banner'
import type { SubstackItemCache } from './substack-api'
import { type FeedItem, type SiteActionCallbacks, type SiteActionDecision, type SiteAdapter } from './types'

const SUBSTACK_ARTICLE_SELECTOR = '[role="article"][aria-label="Note"], [role="article"][aria-label="Post"]'
const NOTE_LINK_SELECTOR = 'a[href*="/note/c-"]'
const NOTE_HREF_RE = /\/(?:@([^/]+)|profile\/([^/]+))\/note\/(c-\d+)/
const PROFILE_HREF_RE = /\/(?:@([^/?#]+)|profile\/([^/?#]+))(?:[?#]|$)/
const POST_HREF_RE = /\/(?:p|home\/post)\/([^/?#]+)/

const SUBSTACK_BANNER_STYLE_ID = 'tf-substack-banner-styles'
const SUBSTACK_BANNER_STYLES = `
.tf-substack-banner {
  width: 100%;
  padding: 14px 24px;
  border-top: 1px solid rgba(0, 0, 0, 0.08);
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-substack-banner {
  border-top-color: rgba(255, 255, 255, 0.1);
}

.tf-substack-banner[data-tf-no-top-border="1"] {
  border-top: none;
}

.tf-substack-banner[data-tf-expanded="1"]:not(.tf-substack-banner--comment) {
  padding: 8px 24px 4px;
  font-size: 12px;
}

.tf-substack-banner--comment {
  padding: 10px 14px;
  margin: 4px 0;
  border-radius: 8px;
  border: 1px solid rgba(0, 0, 0, 0.08);
  background: rgba(0, 0, 0, 0.03);
  font-size: 12px;
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-substack-banner--comment {
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
}
`

function extractDomain(href: string | null | undefined): string | undefined {
  if (!href) return undefined
  try {
    return new URL(href).hostname.replace(/^www\./, '')
  } catch {
    return undefined
  }
}

function extractAuthorFromDom(el: Element): { handle: string; name?: string } {
  let handle = ''
  let name: string | undefined

  for (const a of el.querySelectorAll('a[href*="/@"], a[href*="/profile/"]')) {
    const href = a.getAttribute('href') ?? ''
    const noteMatch = href.match(NOTE_HREF_RE)
    if (noteMatch) {
      const slug = noteMatch[1] || noteMatch[2]
      if (slug && !handle) handle = slug
      continue
    }
    const profileMatch = href.match(PROFILE_HREF_RE)
    if (profileMatch) {
      const slug = profileMatch[1] || profileMatch[2]
      if (slug && !handle) handle = slug
      const text = a.textContent?.trim()
      if (text && !name) {
        name = text
      }
      if (handle && name) break
    }
  }

  return name ? { handle, name } : { handle }
}

function extractBodyTextFromDom(el: Element): string {
  const editor = el.querySelector('.FeedProseMirror, .ProseMirror')
  if (editor) {
    const paragraphs = [...editor.querySelectorAll('p')].map((p) => p.textContent?.trim() ?? '').filter(Boolean)
    if (paragraphs.length > 0) return paragraphs.join('\n')
    const raw = editor.textContent?.trim() ?? ''
    if (raw) return raw
  }

  // Fallback for newsletter Post cards shared in the Notes feed
  const postLink = el.querySelector('a[href*="/p/"], a[href*="/home/post/"]')
  return postLink?.textContent?.trim() ?? ''
}

/**
 * Given a detail-page comment's `<a href=".../note/c-123">` link (outside `[role="article"]`),
 * find the comment row element that contains this comment's avatar + header + body WITHOUT
 * swallowing sibling/child reply comments.
 */
function findCommentContainer(noteLink: Element): Element | null {
  let cur: Element | null = noteLink.parentElement
  let best: Element | null = null

  for (let depth = 0; depth < 10 && cur && cur !== document.body; depth++) {
    if (cur.matches(SUBSTACK_ARTICLE_SELECTOR)) return null
    const linkCount = cur.querySelectorAll(NOTE_LINK_SELECTOR).length
    if (linkCount > 1) break
    if (cur.querySelector('.FeedProseMirror, .ProseMirror')) {
      best = cur
    }
    cur = cur.parentElement
  }

  return best
}

/** Extract a Substack Note, Post card, or detail-page Comment, enriched with Vista API cache when available */
export function extractSubstackItem(
  el: Element,
  apiCache?: SubstackItemCache,
  forcedKind?: 'post' | 'comment',
): FeedItem | null {
  // Ignore nested quoted notes/posts inside an outer article
  if (!forcedKind && el.parentElement?.closest(SUBSTACK_ARTICLE_SELECTOR)) return null

  const domAuthor = extractAuthorFromDom(el)
  const domText = extractBodyTextFromDom(el)

  let id = ''
  let url: string | undefined

  const noteLink = el.querySelector(NOTE_LINK_SELECTOR)
  const noteHref = noteLink?.getAttribute('href')
  if (noteHref) {
    const m = noteHref.match(NOTE_HREF_RE)
    if (m?.[3]) {
      id = m[3]
      url = noteHref.startsWith('http') ? noteHref : `https://substack.com${noteHref}`
    }
  }

  if (!id) {
    const postLink = el.querySelector('a[href*="/p/"], a[href*="/home/post/"]')
    const postHref = postLink?.getAttribute('href')
    if (postHref) {
      const m = postHref.match(POST_HREF_RE)
      url = postHref.startsWith('http') ? postHref : `https://substack.com${postHref}`
      id = m?.[1] ? (m[1].startsWith('p-') ? m[1] : `p:${m[1]}`) : url
    }
  }

  const cached = id ? apiCache?.get(id) : undefined
  const text = cached?.text || domText
  if (!id && !text) return null
  if (!id) id = `substack:${domAuthor.handle}:${text.slice(0, 64)}`

  const authorHandle = cached?.authorHandle || domAuthor.handle
  const authorName = cached?.authorName || domAuthor.name
  const kind: 'post' | 'comment' = forcedKind ?? cached?.kind ?? 'post'

  // External link domain if any (skip substack.com profile/note self-links)
  let domain = cached?.domain
  if (!domain) {
    for (const a of el.querySelectorAll('a[href^="http"]')) {
      const href = a.getAttribute('href')
      const d = extractDomain(href)
      if (d && d !== 'substack.com') {
        domain = d
        break
      }
    }
  }

  return {
    platform: 'substack',
    id,
    kind,
    title: cached?.title,
    text,
    url: url ?? cached?.url,
    domain,
    score: cached?.likeCount,
    author: {
      handle: authorHandle,
      name: authorName,
      verified: cached?.isVerified ?? false,
    },
    element: el,
  }
}

function formatDecisionBanner(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks) {
  ensureStyleTag(SUBSTACK_BANNER_STYLE_ID, SUBSTACK_BANNER_STYLES)
  const className = item.kind === 'comment' ? 'tf-substack-banner tf-substack-banner--comment' : 'tf-substack-banner'
  const author = item.author.name || (item.author.handle ? `@${item.author.handle}` : undefined)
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

/** Cached `borderTopWidth !== '0px'` readings populated in a single read pass before DOM writes. */
const substackTopBorderCache = new WeakMap<Element, boolean>()

function prepareSubstackActions(items: FeedItem[]): void {
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    if (item.kind !== 'post') continue
    const el = item.element
    if (!substackTopBorderCache.has(el) && el.isConnected) {
      substackTopBorderCache.set(el, getComputedStyle(el).borderTopWidth !== '0px')
    }
  }
}

function clearSubstackAction(item: FeedItem): void {
  const prev = item.element.previousElementSibling
  if (prev?.getAttribute('data-tf-substack-banner-for') === item.id) {
    prev.remove()
  }
  item.element.removeAttribute('data-tf-hidden')
  item.element.removeAttribute(SITE_ACTION_SIG_ATTR)
}

function applySubstackAction(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks): void {
  const isHide =
    (decision.kind === 'rule' && decision.action === 'hide') ||
    (decision.kind === 'ai' && decision.displayMode === 'hidden')
  const isExpanded = !isHide && Boolean(callbacks.initialExpanded)
  const actionSig = getSiteActionSignature(decision)
  const existingBanner =
    item.element.previousElementSibling?.getAttribute('data-tf-substack-banner-for') === item.id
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

  let hasTopBorder = false
  if (!isHide && item.kind === 'post' && item.element.parentElement) {
    const cached = substackTopBorderCache.get(item.element)
    if (cached !== undefined) {
      hasTopBorder = cached
    } else {
      hasTopBorder = getComputedStyle(item.element).borderTopWidth !== '0px'
      substackTopBorderCache.set(item.element, hasTopBorder)
    }
  }

  clearSubstackAction(item)
  item.element.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
  if (!isExpanded) {
    item.element.setAttribute('data-tf-hidden', '1')
  }
  if (!isHide && item.element.parentElement) {
    const banner = formatDecisionBanner(item, decision, callbacks)
    banner.setAttribute('data-tf-substack-banner-for', item.id)
    if (item.kind === 'post' && !hasTopBorder) {
      banner.setAttribute('data-tf-no-top-border', '1')
    }
    item.element.parentElement.insertBefore(banner, item.element)
  }
}

export function createSubstackAdapter(apiCache?: SubstackItemCache): SiteAdapter {
  return {
    id: 'substack',

    observe(onItems) {
      const collectFrom = (root: ParentNode): FeedItem[] => {
        const items: FeedItem[] = []
        const seen = new Set<string>()

        // 1. Feed Notes & shared Post cards (`[role="article"]`)
        const articleCandidates: Element[] = []
        if (root instanceof Element && root.matches(SUBSTACK_ARTICLE_SELECTOR)) {
          articleCandidates.push(root)
        }
        for (const el of root.querySelectorAll(SUBSTACK_ARTICLE_SELECTOR)) {
          articleCandidates.push(el)
        }
        for (const el of articleCandidates) {
          const item = extractSubstackItem(el, apiCache)
          if (item && !seen.has(item.id)) {
            seen.add(item.id)
            items.push(item)
          }
        }

        // 2. Detail-page comments & replies (outside `[role="article"]`)
        const noteLinks: Element[] = []
        if (root instanceof Element && root.matches(NOTE_LINK_SELECTOR)) {
          noteLinks.push(root)
        }
        for (const a of root.querySelectorAll(NOTE_LINK_SELECTOR)) {
          noteLinks.push(a)
        }
        for (const a of noteLinks) {
          if (a.closest(SUBSTACK_ARTICLE_SELECTOR)) continue
          const container = findCommentContainer(a)
          if (!container) continue
          const item = extractSubstackItem(container, apiCache, 'comment')
          if (item && !seen.has(item.id)) {
            seen.add(item.id)
            items.push(item)
          }
        }

        return items
      }

      const initial = collectFrom(document)
      if (initial.length > 0) onItems(initial)

      const observer = new MutationObserver((mutations) => {
        const candidates = new Set<Element>()
        for (const m of mutations) {
          if (m.target instanceof Element && m.target.closest('[data-tf-substack-banner-for]')) {
            continue
          }
          for (const node of m.addedNodes) {
            if (!(node instanceof Element)) continue
            if (node.hasAttribute('data-tf-substack-banner-for')) continue
            candidates.add(node)
          }
        }
        if (candidates.size === 0) return

        const items: FeedItem[] = []
        const seen = new Set<string>()
        for (const node of candidates) {
          if (!node.isConnected) continue
          const articleHost = node.closest(SUBSTACK_ARTICLE_SELECTOR)
          const targets = articleHost ? [articleHost] : [node]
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

    prepareActions: prepareSubstackActions,
    applyAction: applySubstackAction,
    clearAction: clearSubstackAction,
  }
}

export const substackAdapter: SiteAdapter = createSubstackAdapter()
