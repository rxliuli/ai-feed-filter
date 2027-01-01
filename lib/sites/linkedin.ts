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

const LINKEDIN_SELECTOR = '[role="listitem"][componentkey^="update-card-focus"], .feed-shared-update-v2[data-urn]'
const PROMOTED_LABELS = new Set([
  'promoted',
  '推广',
  'sponsorisé',
  'gesponsert',
  'promocionado',
  'promovido',
  'プロモーション',
  '프로모션',
  'sponsorizzato',
])
const SOCIAL_CONTEXT_RE =
  /\b(reposted|likes|commented on|celebrates|supports|loves|finds this insightful|found this)\b/i
const AUTHOR_LINK_RE = /\/(in|company|showcase|school)\/([^/?#]+)/

const LINKEDIN_BANNER_STYLE_ID = 'tf-linkedin-banner-styles'
const LINKEDIN_BANNER_STYLES = `
.tf-linkedin-banner {
  width: 100%;
  padding: 10px 16px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid rgba(140, 140, 140, 0.2);
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-linkedin-banner {
  background: #1b1f23;
  border-color: rgba(255, 255, 255, 0.12);
}

.tf-linkedin-banner[data-tf-expanded="1"] {
  padding: 8px 16px;
  margin-bottom: 6px;
  font-size: 12px;
}
`

function cleanPostText(raw: string): string {
  return raw
    .replace(/(?:…|\.{3})\s*more\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanAuthorName(raw: string): string {
  return raw
    .replace(/\s*•\s*(?:1st|2nd|3rd\+?|Following).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractAuthor(el: Element, textBox: Element | null): { handle: string; name?: string } {
  // Check whether the first <p> is a social context header ("X reposted this" / "X likes this")
  const firstP = el.querySelector('p')?.textContent?.trim() ?? ''
  const hasSocialContext = SOCIAL_CONTEXT_RE.test(firstP)

  const authorLinks: Array<{ handle: string; name: string }> = []
  const seen = new Set<string>()

  for (const a of el.querySelectorAll('a[href]')) {
    // Only inspect links before the post body commentary
    if (textBox && textBox.contains(a)) continue
    if (textBox && (a.compareDocumentPosition(textBox) & Node.DOCUMENT_POSITION_PRECEDING) !== 0) {
      continue
    }
    const href = a.getAttribute('href') ?? ''
    const m = href.match(AUTHOR_LINK_RE)
    if (!m || !m[2]) continue
    const text = cleanAuthorName(a.textContent ?? '')
    if (!text) continue
    let handle = m[2]
    try {
      handle = decodeURIComponent(handle)
    } catch {
      // Keep raw slug if malformed percent-encoding
    }
    if (seen.has(handle)) continue
    seen.add(handle)
    authorLinks.push({ handle, name: text })
  }

  const picked = hasSocialContext && authorLinks.length > 1 ? authorLinks[1] : authorLinks[0]
  if (!picked) return { handle: '' }
  return { handle: picked.handle, name: picked.name }
}

function detectPromoted(el: Element, textBox: Element | null): boolean {
  for (const node of el.querySelectorAll('p, span')) {
    if (textBox && textBox.contains(node)) continue
    if (textBox && (node.compareDocumentPosition(textBox) & Node.DOCUMENT_POSITION_PRECEDING) !== 0) {
      continue
    }
    // Only check leaf-ish elements so we don't match a whole card container
    if (node.children.length > 0) continue
    const t = node.textContent?.trim().toLowerCase() ?? ''
    if (PROMOTED_LABELS.has(t)) return true
  }
  return false
}

/** Extract a LinkedIn feed post card (`[role="listitem"][componentkey^="update-card-focus"]` or legacy `.feed-shared-update-v2`) */
export function extractLinkedInPost(el: Element): FeedItem | null {
  const textBox = el.querySelector(
    '[data-testid="expandable-text-box"], .feed-shared-update-v2__description, .update-components-text',
  )
  const text = textBox ? cleanPostText(textBox.textContent ?? '') : ''
  const isPromoted = detectPromoted(el, textBox)

  // Skip non-post feed widgets (e.g. "Recommended for you" follow carousels) that have neither commentary nor Promoted badge
  if (!text && !isPromoted) return null

  const id = el.getAttribute('componentkey') || el.getAttribute('data-urn') || `li:${text.slice(0, 64)}`
  const author = extractAuthor(el, textBox)

  return {
    platform: 'linkedin',
    id,
    kind: 'post',
    text,
    author,
    isPromoted,
    element: el,
  }
}

function formatDecisionBanner(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks) {
  ensureStyleTag(LINKEDIN_BANNER_STYLE_ID, LINKEDIN_BANNER_STYLES)
  const author = item.author.name || item.author.handle || undefined
  if (decision.kind === 'ai') {
    const pct = Math.round(decision.score * 100)
    return createCollapseBanner({
      className: 'tf-linkedin-banner',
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
    className: 'tf-linkedin-banner',
    label: `Collapsed · ${decision.ruleName}`,
    author,
    onShow: callbacks.onExpand,
  })
}

function clearLinkedInAction(item: FeedItem): void {
  const prev = item.element.previousElementSibling
  if (prev?.getAttribute('data-tf-li-banner-for') === item.id) {
    prev.remove()
  }
  item.element.removeAttribute('data-tf-hidden')
  item.element.removeAttribute(SITE_ACTION_SIG_ATTR)
}

function applyLinkedInAction(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks): void {
  const isHide =
    (decision.kind === 'rule' && decision.action === 'hide') ||
    (decision.kind === 'ai' && decision.displayMode === 'hidden')
  const isExpanded = !isHide && Boolean(callbacks.initialExpanded)
  const actionSig = getSiteActionSignature(decision)
  const existingBanner =
    item.element.previousElementSibling?.getAttribute('data-tf-li-banner-for') === item.id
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

  clearLinkedInAction(item)
  item.element.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
  if (!isExpanded) {
    item.element.setAttribute('data-tf-hidden', '1')
  }
  if (!isHide && item.element.parentElement) {
    const banner = formatDecisionBanner(item, decision, callbacks)
    banner.setAttribute('data-tf-li-banner-for', item.id)
    item.element.parentElement.insertBefore(banner, item.element)
  }
}

export const linkedinAdapter: SiteAdapter = {
  id: 'linkedin',

  observe(onItems) {
    const collectFrom = (root: ParentNode): FeedItem[] => {
      const items: FeedItem[] = []
      if (root instanceof Element && root.matches(LINKEDIN_SELECTOR)) {
        const item = extractLinkedInPost(root)
        if (item) items.push(item)
      }
      for (const el of root.querySelectorAll(LINKEDIN_SELECTOR)) {
        const item = extractLinkedInPost(el)
        if (item) items.push(item)
      }
      return items
    }

    const initial = collectFrom(document)
    if (initial.length > 0) onItems(initial)

    const observer = new MutationObserver((mutations) => {
      const candidates = new Set<Element>()
      for (const m of mutations) {
        if (m.target instanceof Element && m.target.closest('[data-tf-li-banner-for]')) {
          continue
        }
        for (const node of m.addedNodes) {
          if (!(node instanceof Element)) continue
          if (node.hasAttribute('data-tf-li-banner-for')) continue
          candidates.add(node)
        }
      }
      if (candidates.size === 0) return

      const items: FeedItem[] = []
      const seen = new Set<string>()
      for (const node of candidates) {
        if (!node.isConnected) continue
        const host = node.closest(LINKEDIN_SELECTOR)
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

  applyAction: applyLinkedInAction,
  clearAction: clearLinkedInAction,
}
