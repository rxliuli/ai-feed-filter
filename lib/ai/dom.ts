import { ensurePageThemeSync, PAGE_THEME_ATTR } from '@/lib/sites/banner'
import type { AiMatchDecision } from './types'

export const ACTION_ATTR = 'data-tf-action'
export const PREVIEW_ATTR = 'data-tf-rule-preview'
export const AI_MODE_ATTR = 'data-tf-ai-mode'
export const AI_TOPIC_ATTR = 'data-tf-ai-topic'
export const AI_BANNER_ATTR = 'data-tf-ai-banner'
export const PREHYDRATE_LABEL_ATTR = 'data-tf-prehydrate-label'
export const PREHYDRATE_ACTION_ATTR = 'data-tf-prehydrate-action'
export const QUOTE_CARD_ATTR = 'data-tf-quote-card'
export const TWEET_ROOT_ATTR = 'data-tf-tweet-root'

const CAPTURE_GUARD_EVENTS = ['click', 'pointerdown', 'mousedown', 'auxclick'] as const
let bannerCaptureGuardInstalled = false
const prehydrateExpandHandlers = new WeakMap<Element, () => void>()

function handleBannerCaptureGuard(e: Event): void {
  const target = e.target instanceof Element ? e.target : null
  if (!target) return
  const prehydrateRoot = target.closest<HTMLElement>(`[${AI_MODE_ATTR}="collapsed"][${PREHYDRATE_LABEL_ATTR}]`)
  if (prehydrateRoot) {
    e.preventDefault()
    e.stopImmediatePropagation()
    if (e.type === 'click' && e instanceof MouseEvent) {
      const rect = prehydrateRoot.getBoundingClientRect()
      if (rect.width > 0 && e.clientX >= rect.right - 72) {
        prehydrateExpandHandlers.get(prehydrateRoot)?.()
      }
    }
    return
  }
  const insideBanner = Boolean(target.closest(`[${AI_BANNER_ATTR}]`))
  const collapsedRoleLink = !insideBanner
    ? target
        .closest('div[role="link"]')
        ?.querySelector(
          `:scope > [${TWEET_ROOT_ATTR}][${AI_MODE_ATTR}="collapsed"], :scope > div > [${TWEET_ROOT_ATTR}][${AI_MODE_ATTR}="collapsed"]`,
        )
    : null
  if (!insideBanner && !collapsedRoleLink) return
  // Let actual banner buttons receive events normally (native <button> is already ignored by X's link handler)
  if (target.closest('button')) return
  e.preventDefault()
  e.stopImmediatePropagation()
}

/**
 * Install a single capture-phase guard on `window` so clicks on non-button areas of collapse
 * banners inside X's new Relay `div[role="link"]` cards (which navigate via React's `onClickCapture`
 * at `#react-root`) cannot accidentally navigate away.
 */
export function ensureBannerCaptureGuard(): void {
  if (bannerCaptureGuardInstalled || typeof window === 'undefined') return
  bannerCaptureGuardInstalled = true
  for (const type of CAPTURE_GUARD_EVENTS) {
    window.addEventListener(type, handleBannerCaptureGuard, true)
  }
}

export function cleanupBannerCaptureGuard(): void {
  if (!bannerCaptureGuardInstalled || typeof window === 'undefined') return
  bannerCaptureGuardInstalled = false
  for (const type of CAPTURE_GUARD_EVENTS) {
    window.removeEventListener(type, handleBannerCaptureGuard, true)
  }
}

const NEW_X_ROOT = `[${TWEET_ROOT_ATTR}]:not([data-testid="tweet"])`
const HIDDEN_ROOT = `[${TWEET_ROOT_ATTR}]:is([${AI_MODE_ATTR}="hidden"], [${ACTION_ATTR}="hide"])`
const VISIBLE_ROOT = `[${TWEET_ROOT_ATTR}]:not([${AI_MODE_ATTR}="hidden"]):not([${ACTION_ATTR}="hide"])`

export const AI_DOM_STYLES = `
  /* Auto-block pending outline & opacity: Classic X tweets & quote cards own their full outer box,
     while New X Relay top-level <article> sits inside a padded wrapper (px-horizontal py-vertical)
     with header/engagement buttons extending into that padding via negative margins. */
  [${TWEET_ROOT_ATTR}][data-testid="tweet"][${ACTION_ATTR}="block-pending"],
  [${QUOTE_CARD_ATTR}][${ACTION_ATTR}="block-pending"],
  div:has(> ${NEW_X_ROOT}[${ACTION_ATTR}="block-pending"]) {
    outline: 2px solid #ef4444 !important;
    outline-offset: -2px !important;
    opacity: 0.5 !important;
    position: relative !important;
  }
  [${TWEET_ROOT_ATTR}][data-testid="tweet"][${PREVIEW_ATTR}="1"],
  [${QUOTE_CARD_ATTR}][${PREVIEW_ATTR}="1"],
  div:has(> ${NEW_X_ROOT}[${PREVIEW_ATTR}="1"]) {
    outline: 2px dashed #f59e0b !important;
    outline-offset: -2px !important;
    background-color: rgba(245, 158, 11, 0.14) !important;
  }
  [${AI_MODE_ATTR}="collapsed"] {
    display: flex !important;
    flex-direction: column !important;
    align-items: stretch !important;
    cursor: default !important;
  }
  [${AI_MODE_ATTR}="expanded"]:not([${QUOTE_CARD_ATTR}="2"]) {
    flex-direction: column !important;
    align-items: stretch !important;
  }
  [${QUOTE_CARD_ATTR}="2"][${AI_MODE_ATTR}="expanded"] {
    flex-wrap: wrap !important;
    align-items: stretch !important;
  }
  [${QUOTE_CARD_ATTR}="2"][${AI_MODE_ATTR}="expanded"] > [${AI_BANNER_ATTR}] {
    flex: 0 0 100% !important;
    width: 100% !important;
  }
  [${QUOTE_CARD_ATTR}][${AI_MODE_ATTR}="collapsed"] {
    min-height: 0 !important;
  }
  [${AI_MODE_ATTR}="collapsed"]:hover {
    background-color: transparent !important;
  }
  [${AI_MODE_ATTR}="collapsed"] > :not([${AI_BANNER_ATTR}]) {
    display: none !important;
  }
  /* Pre-hydration attribute-only collapse banner on New X SSR: renders the identical 1-line
     collapsed row via CSS pseudo-elements without inserting a child DOM node into <article>
     before React 19 finishes hydrating <Suspense>, preventing hydration mismatch remounts. */
  [${AI_MODE_ATTR}="collapsed"][${PREHYDRATE_LABEL_ATTR}] {
    display: flex !important;
    flex-direction: row !important;
    align-items: center !important;
    justify-content: space-between !important;
    gap: 12px !important;
    padding-block: 10px !important;
    padding-inline: var(--spacing-horizontal, 16px) !important;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
    font-size: 13px !important;
    line-height: 1.4 !important;
    color: #52525b !important;
    box-sizing: border-box !important;
    user-select: none !important;
  }
  [${QUOTE_CARD_ATTR}][${AI_MODE_ATTR}="collapsed"][${PREHYDRATE_LABEL_ATTR}] {
    padding: 10px 12px !important;
  }
  :root[${PAGE_THEME_ATTR}="dark"] [${AI_MODE_ATTR}="collapsed"][${PREHYDRATE_LABEL_ATTR}] {
    color: #9ca3af !important;
  }
  [${AI_MODE_ATTR}="collapsed"][${PREHYDRATE_LABEL_ATTR}]::before {
    content: attr(${PREHYDRATE_LABEL_ATTR});
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [${AI_MODE_ATTR}="collapsed"][${PREHYDRATE_LABEL_ATTR}]::after {
    content: attr(${PREHYDRATE_ACTION_ATTR});
    color: #4f46e5;
    font-weight: 500;
    flex-shrink: 0;
    white-space: nowrap;
    cursor: pointer;
  }
  :root[${PAGE_THEME_ATTR}="dark"] [${AI_MODE_ATTR}="collapsed"][${PREHYDRATE_LABEL_ATTR}]::after {
    color: #a5b4fc;
  }
  /* New X Relay top-level tweet wrapper when collapsed: strip outer px-horizontal/py-vertical padding,
     hover tint, pointer cursor, and non-article siblings (overlay link / facepile) so the collapse row
     stays compact between dividers with zero exposed clickable padding. */
  div:has(> ${NEW_X_ROOT}[${AI_MODE_ATTR}="collapsed"]) {
    padding: 0 !important;
    cursor: default !important;
    background-color: transparent !important;
  }
  div:has(> ${NEW_X_ROOT}[${AI_MODE_ATTR}="collapsed"]):hover,
  div[role="link"]:has(> div > ${NEW_X_ROOT}[${AI_MODE_ATTR}="collapsed"]),
  div[role="link"]:has(> div > ${NEW_X_ROOT}[${AI_MODE_ATTR}="collapsed"]):hover {
    cursor: default !important;
    background-color: transparent !important;
  }
  div:has(> ${NEW_X_ROOT}[${AI_MODE_ATTR}="collapsed"])::before,
  div[role="link"]:has(> div > ${NEW_X_ROOT}[${AI_MODE_ATTR}="collapsed"])::before {
    opacity: 0 !important;
  }
  div:has(> ${NEW_X_ROOT}[${AI_MODE_ATTR}="collapsed"]) > :not([${TWEET_ROOT_ATTR}]) {
    display: none !important;
  }
  /* New X Relay top-level tweet wrapper when expanded: drop only the outer top padding so the banner
     does not stack double vertical spacing above itself while preserving inline/bottom tweet padding. */
  div:has(> ${NEW_X_ROOT}[${AI_MODE_ATTR}="expanded"]) {
    padding-block-start: 0 !important;
  }
  [data-testid="cellInnerDiv"]:has(${HIDDEN_ROOT}) {
    display: none !important;
  }
  /* New X Relay: hide the individual tweet entry wrapper (covers multi-tweet conversation modules
     and non-virtualized lists without li[data-index]). */
  div:has(> ${NEW_X_ROOT}:is([${AI_MODE_ATTR}="hidden"], [${ACTION_ATTR}="hide"])),
  div[role="link"]:has(> div > ${NEW_X_ROOT}:is([${AI_MODE_ATTR}="hidden"], [${ACTION_ATTR}="hide"])) {
    display: none !important;
  }
  /* New X Relay frontend uses TanStack Virtual (position: absolute + ResizeObserver on li[data-index]).
     Setting display:none or height:0 causes the virtualizer to ignore the measurement and retain the
     previous height, leaving huge blank gaps. Keeping li at 1px while hiding its children lets the
     virtualizer measure 1px and immediately reflow all subsequent items cleanly — scoped to rows
     where no remaining visible top-level tweet shares the same li[data-index]. */
  li[data-index]:has(${HIDDEN_ROOT}):not(:has(${VISIBLE_ROOT})) {
    height: 1px !important;
    min-height: 0 !important;
    overflow: hidden !important;
    padding: 0 !important;
    margin: 0 !important;
    border: 0 !important;
    list-style: none !important;
    opacity: 0 !important;
    pointer-events: none !important;
  }
  li[data-index]:has(${HIDDEN_ROOT}):not(:has(${VISIBLE_ROOT})) > * {
    display: none !important;
  }
  [${QUOTE_CARD_ATTR}]:is([${AI_MODE_ATTR}="hidden"], [${ACTION_ATTR}="hide"]) {
    display: none !important;
  }
  [${AI_BANNER_ATTR}] {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 0 -16px;
    padding: 10px 16px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 13px;
    line-height: 1.4;
    color: #52525b;
    background: transparent;
    border-radius: 0;
    box-sizing: border-box;
    user-select: none;
    cursor: default;
  }
  ${NEW_X_ROOT}[${AI_MODE_ATTR}="collapsed"] > [${AI_BANNER_ATTR}] {
    margin: 0;
    padding-block: 10px;
    padding-inline: var(--spacing-horizontal, 16px);
    width: 100%;
  }
  [${QUOTE_CARD_ATTR}] > [${AI_BANNER_ATTR}] {
    margin: 0;
    padding: 10px 12px;
    width: 100%;
  }
  :root[${PAGE_THEME_ATTR}="dark"] [${AI_BANNER_ATTR}] {
    color: #9ca3af;
  }
  [${AI_MODE_ATTR}="expanded"] > [${AI_BANNER_ATTR}] {
    padding: 8px 16px 4px;
    font-size: 12px;
  }
  ${NEW_X_ROOT}[${AI_MODE_ATTR}="expanded"] > [${AI_BANNER_ATTR}] {
    margin-block: 0;
    margin-inline: calc(var(--spacing-horizontal, 16px) * -1);
    padding-block: 8px 6px;
    padding-inline: var(--spacing-horizontal, 16px);
  }
  [${QUOTE_CARD_ATTR}][${AI_MODE_ATTR}="expanded"] > [${AI_BANNER_ATTR}] {
    padding: 8px 12px 4px;
  }
  [${AI_BANNER_ATTR}] .tf-ai-info {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [${AI_BANNER_ATTR}] .tf-ai-badge {
    font-size: 11px;
    font-weight: 600;
    color: #4f46e5;
    flex-shrink: 0;
  }
  :root[${PAGE_THEME_ATTR}="dark"] [${AI_BANNER_ATTR}] .tf-ai-badge {
    color: #a5b4fc;
  }
  [${AI_BANNER_ATTR}] .tf-ai-sep {
    opacity: 0.45;
    flex-shrink: 0;
  }
  [${AI_BANNER_ATTR}] .tf-ai-meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    opacity: 0.85;
  }
  [${AI_BANNER_ATTR}] .tf-ai-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }
  [${AI_BANNER_ATTR}] button.tf-ai-btn {
    appearance: none;
    border: none;
    background: transparent;
    color: #4f46e5;
    font: inherit;
    font-weight: 500;
    padding: 0;
    margin: 0;
    cursor: pointer;
    transition: color 120ms ease, opacity 120ms ease;
    white-space: nowrap;
  }
  [${AI_BANNER_ATTR}] button.tf-ai-btn:hover {
    color: #3730a3;
    text-decoration: underline;
  }
  :root[${PAGE_THEME_ATTR}="dark"] [${AI_BANNER_ATTR}] button.tf-ai-btn {
    color: #a5b4fc;
  }
  :root[${PAGE_THEME_ATTR}="dark"] [${AI_BANNER_ATTR}] button.tf-ai-btn:hover {
    color: #c7d2fe;
  }
  [${AI_BANNER_ATTR}] button.tf-ai-btn--muted {
    color: #52525b;
    font-weight: 400;
  }
  :root[${PAGE_THEME_ATTR}="dark"] [${AI_BANNER_ATTR}] button.tf-ai-btn--muted {
    color: #9ca3af;
  }
`

export interface CollapsedBannerOptions {
  /** Stable identifier for dedup (e.g. `rule:<id>` or `ai:<topicId>`) */
  key: string
  /** Optional short badge (e.g. 'AI'); omitted for deterministic rules */
  badge?: string
  /** Main label (e.g. 'Collapsed · Rule Name' or 'Politics (92%)') */
  badgeText: string
  username: string
  initialExpanded?: boolean
  /**
   * When true, collapses via attributes + CSS pseudo-elements without inserting a child
   * `<div>` into `el`, preserving React 19 SSR hydration on un-hydrated `<article>` subtrees.
   */
  deferBannerDom?: boolean
  onToggleExpand?: (expanded: boolean) => void
  feedback?: {
    label: string
    title?: string
    onClick: () => void
  }
}

export interface ApplyAiActionOptions {
  username: string
  tweetText: string
  initialExpanded?: boolean
  deferBannerDom?: boolean
  onToggleExpand?: (expanded: boolean) => void
  onNotTopic: () => void
}

export function clearAiAction(el: Element): void {
  const article = el as HTMLElement
  prehydrateExpandHandlers.delete(article)
  if (!article.getAttribute(AI_MODE_ATTR) && !article.hasAttribute(PREHYDRATE_LABEL_ATTR)) return
  article.removeAttribute(AI_MODE_ATTR)
  article.removeAttribute(AI_TOPIC_ATTR)
  article.removeAttribute(PREHYDRATE_LABEL_ATTR)
  article.removeAttribute(PREHYDRATE_ACTION_ATTR)
  const banner = article.querySelector(`:scope > [${AI_BANNER_ATTR}]`)
  if (banner) banner.remove()
}

/**
 * Shared one-line collapse banner used by both deterministic rules (`action: 'mark'`)
 * and AI topics (`displayMode: 'collapsed'`).
 */
export function applyCollapsedBanner(el: Element, options: CollapsedBannerOptions): void {
  const article = el as HTMLElement
  // For rules without a feedback action, expanded means revealed (no lingering banner)
  if (options.initialExpanded && !options.feedback) {
    clearAiAction(article)
    return
  }

  const effectiveMode = options.initialExpanded ? 'expanded' : 'collapsed'
  const useDeferredDom = Boolean(options.deferBannerDom) && effectiveMode === 'collapsed'

  if (
    article.getAttribute(AI_TOPIC_ATTR) === options.key &&
    article.getAttribute(AI_MODE_ATTR) === effectiveMode &&
    useDeferredDom === article.hasAttribute(PREHYDRATE_LABEL_ATTR)
  ) {
    return
  }

  clearAiAction(article)
  article.setAttribute(AI_MODE_ATTR, effectiveMode)
  article.setAttribute(AI_TOPIC_ATTR, options.key)

  ensurePageThemeSync()
  ensureBannerCaptureGuard()

  if (useDeferredDom) {
    const mainText = options.badge ? options.badgeText : `Collapsed · ${options.badgeText}`
    const fullLabel = [options.badge, mainText, options.username ? `from @${options.username}` : '']
      .filter(Boolean)
      .join(' · ')
    article.setAttribute(PREHYDRATE_LABEL_ATTR, fullLabel)
    article.setAttribute(PREHYDRATE_ACTION_ATTR, 'Show')
    prehydrateExpandHandlers.set(article, () => {
      if (!options.feedback) {
        clearAiAction(article)
      }
      options.onToggleExpand?.(true)
    })
    return
  }
  const banner = document.createElement('div')
  banner.setAttribute(AI_BANNER_ATTR, '')
  banner.setAttribute('translate', 'no')
  const stopBubble = (e: Event) => {
    e.stopPropagation()
  }
  banner.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
  })
  banner.addEventListener('mousedown', stopBubble)
  banner.addEventListener('pointerdown', stopBubble)
  banner.addEventListener('keydown', stopBubble)

  const info = document.createElement('div')
  info.className = 'tf-ai-info'

  if (options.badge) {
    const badge = document.createElement('span')
    badge.className = 'tf-ai-badge'
    badge.textContent = options.badge
    info.appendChild(badge)
  }

  const label = document.createElement('span')
  label.textContent = options.badge ? options.badgeText : `Collapsed · ${options.badgeText}`
  info.appendChild(label)

  if (options.username) {
    const sep = document.createElement('span')
    sep.className = 'tf-ai-sep'
    sep.textContent = '·'
    info.appendChild(sep)

    const meta = document.createElement('span')
    meta.className = 'tf-ai-meta'
    meta.textContent = `from @${options.username}`
    info.appendChild(meta)
  }

  const actions = document.createElement('div')
  actions.className = 'tf-ai-actions'

  if (options.feedback) {
    const fb = options.feedback
    const feedbackBtn = document.createElement('button')
    feedbackBtn.type = 'button'
    feedbackBtn.className = 'tf-ai-btn tf-ai-btn--muted'
    feedbackBtn.textContent = fb.label
    if (fb.title) {
      feedbackBtn.title = fb.title
      feedbackBtn.setAttribute('aria-description', fb.title)
    }
    feedbackBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      clearAiAction(article)
      fb.onClick()
    })
    actions.appendChild(feedbackBtn)
  }

  const toggleBtn = document.createElement('button')
  toggleBtn.type = 'button'
  toggleBtn.className = 'tf-ai-btn'
  toggleBtn.textContent = effectiveMode === 'expanded' ? 'Collapse' : 'Show'
  if (options.feedback) {
    toggleBtn.setAttribute('aria-expanded', effectiveMode === 'expanded' ? 'true' : 'false')
  }
  toggleBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const current = article.getAttribute(AI_MODE_ATTR)
    if (current === 'collapsed') {
      if (!options.feedback) {
        clearAiAction(article)
        options.onToggleExpand?.(true)
      } else {
        article.setAttribute(AI_MODE_ATTR, 'expanded')
        toggleBtn.textContent = 'Collapse'
        toggleBtn.setAttribute('aria-expanded', 'true')
        options.onToggleExpand?.(true)
      }
    } else {
      article.setAttribute(AI_MODE_ATTR, 'collapsed')
      toggleBtn.textContent = 'Show'
      if (options.feedback) {
        toggleBtn.setAttribute('aria-expanded', 'false')
      }
      options.onToggleExpand?.(false)
    }
  })
  actions.appendChild(toggleBtn)

  banner.appendChild(info)
  banner.appendChild(actions)
  article.prepend(banner)
}

export function applyAiAction(el: Element, decision: AiMatchDecision, options: ApplyAiActionOptions): void {
  const article = el as HTMLElement

  if (decision.displayMode === 'hidden') {
    const key = `ai:${decision.topicId}`
    if (article.getAttribute(AI_TOPIC_ATTR) === key && article.getAttribute(AI_MODE_ATTR) === 'hidden') {
      return
    }
    clearAiAction(article)
    article.setAttribute(AI_MODE_ATTR, 'hidden')
    article.setAttribute(AI_TOPIC_ATTR, key)
    return
  }

  applyCollapsedBanner(el, {
    key: `ai:${decision.topicId}`,
    badge: 'AI',
    badgeText: `${decision.topicName} (${Math.round(decision.score * 100)}%)`,
    username: options.username,
    initialExpanded: options.initialExpanded,
    deferBannerDom: options.deferBannerDom,
    onToggleExpand: options.onToggleExpand,
    feedback: {
      label: 'Wrong',
      title: `Not ${decision.topicName} — restore post and teach AI not to flag similar posts`,
      onClick: options.onNotTopic,
    },
  })
}
