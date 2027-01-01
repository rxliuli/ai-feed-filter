import {
  createCollapseBanner,
  ensureStyleTag,
  formatAiFeedbackTitle,
  getSiteActionSignature,
  SITE_ACTION_SIG_ATTR,
  syncBannerExpandedState,
} from './banner'
import type { FeedItem, SiteActionCallbacks, SiteActionDecision, SiteAdapter } from './types'

function parsePoints(text: string | null | undefined): number | undefined {
  if (!text) return undefined
  const m = text.match(/(\d+)/)
  return m ? Number(m[1]) : undefined
}

/** Extract a Hacker News submission row (`tr.athing.submission`) */
export function extractHnSubmission(tr: Element): FeedItem | null {
  const id = tr.getAttribute('id')?.trim()
  if (!id) return null
  const link = tr.querySelector('.titleline > a')
  const title = link?.textContent?.trim() ?? ''
  if (!title) return null

  const href = link?.getAttribute('href') ?? undefined
  const url = href ? (href.startsWith('http') ? href : `https://news.ycombinator.com/${href}`) : undefined
  const domain = tr.querySelector('.sitestr')?.textContent?.trim() || undefined

  const subRow = tr.nextElementSibling
  const author = subRow?.querySelector('a.hnuser, .hnuser, a[href^="user?id="]')?.textContent?.trim() ?? ''
  const score = parsePoints(subRow?.querySelector('.score')?.textContent)

  return {
    platform: 'hackernews',
    id,
    kind: 'post',
    title,
    text: title,
    url,
    domain,
    author: { handle: author },
    score,
    element: tr,
  }
}

/** Extract a Hacker News comment row (`tr.athing.comtr`) */
export function extractHnComment(tr: Element): FeedItem | null {
  const id = tr.getAttribute('id')?.trim()
  if (!id) return null
  const commText = tr.querySelector('.commtext')
  const text = commText?.textContent?.trim() ?? ''
  if (!text) return null

  const author = tr.querySelector('a.hnuser, .comhead a[href^="user?id="]')?.textContent?.trim() ?? ''
  return {
    platform: 'hackernews',
    id,
    kind: 'comment',
    text,
    url: `https://news.ycombinator.com/item?id=${id}`,
    author: { handle: author },
    element: tr,
  }
}

function getSubmissionGroup(tr: Element): Element[] {
  const rows: Element[] = [tr]
  const sub = tr.nextElementSibling
  if (sub && sub.tagName === 'TR' && !sub.classList.contains('athing')) {
    rows.push(sub)
    const spacer = sub.nextElementSibling
    if (spacer && spacer.tagName === 'TR' && spacer.classList.contains('spacer')) {
      rows.push(spacer)
    }
  }
  return rows
}

const HN_BANNER_STYLE_ID = 'tf-hn-banner-styles'
const HN_BANNER_STYLES = `
.tf-hn-banner {
  display: inline-flex;
  justify-content: flex-start;
  padding: 0;
  margin: 0;
  gap: 6px;
  font-family: Verdana, Geneva, sans-serif;
  font-size: 9pt;
  line-height: 1.35;
  color: #828282;
}

.tf-hn-banner .tf-site-banner-badge {
  font-size: 9pt;
  font-weight: 600;
  color: #828282;
}

.tf-hn-banner .tf-site-banner-actions {
  gap: 5px;
}

.tf-hn-banner .tf-site-banner-btn,
.tf-hn-banner .tf-site-banner-btn--muted {
  color: #828282;
  font-weight: 400;
}

.tf-hn-banner .tf-site-banner-btn:hover,
.tf-hn-banner .tf-site-banner-btn--muted:hover {
  color: #000000;
  text-decoration: underline;
}

/* Keep HN's 14px upvote arrow column from collapsing to 0px when all real submission rows are collapsed */
tr[data-tf-hn-banner-for] td.votelinks::before {
  content: "";
  display: block;
  width: 14px;
  height: 1px;
}
`

function formatDecisionBanner(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks) {
  ensureStyleTag(HN_BANNER_STYLE_ID, HN_BANNER_STYLES)
  const author = item.author.handle || undefined
  if (decision.kind === 'ai') {
    const pct = Math.round(decision.score * 100)
    return createCollapseBanner({
      className: 'tf-hn-banner',
      theme: 'light',
      badge: '[AI]',
      label: `${decision.topicName} (${pct}%)`,
      author,
      showLabel: '[show]',
      collapseLabel: '[collapse]',
      initialExpanded: callbacks.initialExpanded,
      feedbackLabel: '[wrong]',
      feedbackTitle: formatAiFeedbackTitle(decision.topicName),
      onShow: callbacks.onExpand,
      onToggleExpand: callbacks.onToggleExpand,
      onFeedback: callbacks.onFeedback,
    })
  }
  return createCollapseBanner({
    className: 'tf-hn-banner',
    theme: 'light',
    label: `Collapsed · ${decision.ruleName}`,
    author,
    showLabel: '[show]',
    onShow: callbacks.onExpand,
  })
}

function clearHnAction(item: FeedItem): void {
  if (item.kind === 'post') {
    const prev = item.element.previousElementSibling
    if (prev?.getAttribute('data-tf-hn-banner-for') === item.id) {
      prev.remove()
    }
    for (const row of getSubmissionGroup(item.element)) {
      row.removeAttribute('data-tf-hidden')
    }
    item.element.removeAttribute(SITE_ACTION_SIG_ATTR)
    return
  }

  // Comment: restore `.commtext` & `.reply` and remove inline banner
  const existingBanner = item.element.querySelector(`[data-tf-hn-banner-for="${CSS.escape(item.id)}"]`)
  existingBanner?.remove()
  const commText = item.element.querySelector('.commtext')
  commText?.removeAttribute('data-tf-hidden')
  commText?.removeAttribute(SITE_ACTION_SIG_ATTR)
  item.element.querySelector('.reply')?.removeAttribute('data-tf-hidden')
}

function applyHnAction(item: FeedItem, decision: SiteActionDecision, callbacks: SiteActionCallbacks): void {
  const isHide =
    (decision.kind === 'rule' && decision.action === 'hide') ||
    (decision.kind === 'ai' && decision.displayMode === 'hidden')
  const isExpanded = !isHide && Boolean(callbacks.initialExpanded)
  const actionSig = getSiteActionSignature(decision)

  if (item.kind === 'post') {
    const group = getSubmissionGroup(item.element)
    // When hiding completely, hide the spacer too; when collapsing, keep the 5px spacer row so vertical rhythm matches native HN
    const rowsToHide = isHide ? group : group.filter((r) => !r.classList.contains('spacer'))
    const existingBanner =
      item.element.previousElementSibling?.getAttribute('data-tf-hn-banner-for') === item.id
        ? item.element.previousElementSibling
        : null
    if (
      item.element.getAttribute(SITE_ACTION_SIG_ATTR) === actionSig &&
      (isHide ? !existingBanner : Boolean(existingBanner))
    ) {
      for (const row of rowsToHide) {
        if (isExpanded) row.removeAttribute('data-tf-hidden')
        else row.setAttribute('data-tf-hidden', '1')
      }
      if (existingBanner) {
        const rankSpan = existingBanner.querySelector<HTMLElement>('.rank')
        if (rankSpan) rankSpan.style.visibility = isExpanded ? 'hidden' : ''
        syncBannerExpandedState(existingBanner, isExpanded, '[show]', '[collapse]')
      }
      return
    }

    clearHnAction(item)
    item.element.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
    if (!isExpanded) {
      for (const row of rowsToHide) {
        row.setAttribute('data-tf-hidden', '1')
      }
    }
    if (!isHide && item.element.parentElement) {
      // Preserve HN's 3-column table rhythm: dimmed rank in col 1, empty vote col 2, native-style text in col 3
      const bannerTr = document.createElement('tr')
      bannerTr.setAttribute('data-tf-hn-banner-for', item.id)
      bannerTr.setAttribute('translate', 'no')

      const rankText = item.element.querySelector('.rank')?.textContent?.trim() ?? ''
      const rankTd = document.createElement('td')
      rankTd.align = 'right'
      rankTd.vAlign = 'top'
      rankTd.className = 'title'
      const rankSpan = document.createElement('span')
      rankSpan.className = 'rank'
      rankSpan.textContent = rankText
      if (isExpanded) rankSpan.style.visibility = 'hidden'
      rankTd.appendChild(rankSpan)

      const voteTd = document.createElement('td')
      voteTd.className = 'votelinks'

      const contentTd = document.createElement('td')
      contentTd.className = 'title'
      contentTd.appendChild(formatDecisionBanner(item, decision, callbacks))

      bannerTr.appendChild(rankTd)
      bannerTr.appendChild(voteTd)
      bannerTr.appendChild(contentTd)
      item.element.parentElement.insertBefore(bannerTr, item.element)
    }
    return
  }

  // Comment: collapse/hide ONLY the comment body so child replies stay intact
  const commText = item.element.querySelector('.commtext')
  if (!commText) return
  const replyEl = item.element.querySelector('.reply')
  const existingBanner = item.element.querySelector(`[data-tf-hn-banner-for="${CSS.escape(item.id)}"]`)
  if (
    commText.getAttribute(SITE_ACTION_SIG_ATTR) === actionSig &&
    (isHide ? !existingBanner : Boolean(existingBanner))
  ) {
    if (isExpanded) {
      commText.removeAttribute('data-tf-hidden')
      replyEl?.removeAttribute('data-tf-hidden')
    } else {
      commText.setAttribute('data-tf-hidden', '1')
      replyEl?.setAttribute('data-tf-hidden', '1')
    }
    if (existingBanner) {
      syncBannerExpandedState(existingBanner, isExpanded, '[show]', '[collapse]')
    }
    return
  }

  clearHnAction(item)
  commText.setAttribute(SITE_ACTION_SIG_ATTR, actionSig)
  if (!isExpanded) {
    commText.setAttribute('data-tf-hidden', '1')
    replyEl?.setAttribute('data-tf-hidden', '1')
  }

  if (!isHide && commText.parentElement) {
    const banner = formatDecisionBanner(item, decision, callbacks)
    banner.setAttribute('data-tf-hn-banner-for', item.id)
    commText.parentElement.insertBefore(banner, commText)
  }
}

export const hackerNewsAdapter: SiteAdapter = {
  id: 'hackernews',

  observe(onItems) {
    const scan = (root: ParentNode) => {
      const items: FeedItem[] = []
      const submissions = root.querySelectorAll('tr.athing.submission')
      for (const tr of submissions) {
        const item = extractHnSubmission(tr)
        if (item) items.push(item)
      }
      const comments = root.querySelectorAll('tr.athing.comtr')
      for (const tr of comments) {
        const item = extractHnComment(tr)
        if (item) items.push(item)
      }
      if (items.length > 0) onItems(items)
    }

    scan(document)

    const observer = new MutationObserver((mutations) => {
      const items: FeedItem[] = []
      for (const m of mutations) {
        if (m.target instanceof Element && m.target.closest('[data-tf-hn-banner-for]')) {
          continue
        }
        for (const node of m.addedNodes) {
          if (!(node instanceof Element)) continue
          if (node.hasAttribute('data-tf-hn-banner-for')) continue
          if (node.matches('tr.athing.submission')) {
            const item = extractHnSubmission(node)
            if (item) items.push(item)
          } else if (node.matches('tr.athing.comtr')) {
            const item = extractHnComment(node)
            if (item) items.push(item)
          } else {
            for (const tr of node.querySelectorAll('tr.athing.submission')) {
              const item = extractHnSubmission(tr)
              if (item) items.push(item)
            }
            for (const tr of node.querySelectorAll('tr.athing.comtr')) {
              const item = extractHnComment(tr)
              if (item) items.push(item)
            }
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

  applyAction: applyHnAction,
  clearAction: clearHnAction,
}
