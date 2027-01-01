import type { SiteActionDecision } from './types'

export const SITE_FILTER_STYLE_ID = 'tf-site-filter-styles'
export const PAGE_THEME_ATTR = 'data-tf-page-theme'
export const SITE_ACTION_SIG_ATTR = 'data-tf-action-sig'

export function getSiteActionSignature(decision: SiteActionDecision): string {
  if (decision.kind === 'ai') {
    return `ai:${decision.topicId}:${Math.round(decision.score * 100)}:${decision.displayMode}`
  }
  return `rule:${decision.ruleName}:${decision.action}`
}

export function formatAiFeedbackTitle(topicName: string): string {
  return `Not ${topicName} — restore post and teach AI not to flag similar posts`
}

/**
 * Update an already-mounted collapse banner's expanded state in place without recreating DOM nodes,
 * preserving keyboard focus on the toggle button and avoiding MutationObserver churn.
 */
export function syncBannerExpandedState(
  bannerRoot: Element,
  expanded: boolean,
  showLabel = 'Show',
  collapseLabel = 'Collapse',
): void {
  const banner = bannerRoot.matches('.tf-site-banner')
    ? (bannerRoot as HTMLElement)
    : bannerRoot.querySelector<HTMLElement>('.tf-site-banner')
  if (!banner) return
  banner.dataset.tfExpanded = expanded ? '1' : '0'
  const toggleBtn = banner.querySelector<HTMLButtonElement>('button[data-tf-toggle-btn="1"]')
  if (toggleBtn && toggleBtn.hasAttribute('aria-expanded')) {
    toggleBtn.textContent = expanded ? collapseLabel : showLabel
    toggleBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false')
  }
}

export const SITE_FILTER_STYLES = `
[data-tf-hidden="1"] {
  display: none !important;
}

.tf-site-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: #52525b;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 13px;
  line-height: 1.4;
  box-sizing: border-box;
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-site-banner:not([data-tf-theme="light"]) {
  color: #9ca3af;
}

.tf-site-banner-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tf-site-banner-badge {
  font-weight: 600;
  font-size: 11px;
  color: #4f46e5;
  flex-shrink: 0;
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-site-banner:not([data-tf-theme="light"]) .tf-site-banner-badge {
  color: #a5b4fc;
}

.tf-site-banner-author {
  opacity: 0.85;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tf-site-banner-sep {
  opacity: 0.45;
  user-select: none;
  flex-shrink: 0;
}

.tf-site-banner-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.tf-site-banner-btn {
  border: none;
  background: transparent;
  padding: 0;
  margin: 0;
  color: #4f46e5;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  text-decoration: none;
  transition: color 0.12s ease, opacity 0.12s ease;
}

.tf-site-banner-btn:hover {
  color: #3730a3;
  text-decoration: underline;
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-site-banner:not([data-tf-theme="light"]) .tf-site-banner-btn {
  color: #a5b4fc;
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-site-banner:not([data-tf-theme="light"]) .tf-site-banner-btn:hover {
  color: #c7d2fe;
}

.tf-site-banner-btn--muted {
  color: #52525b;
  font-weight: 400;
}

:root[${PAGE_THEME_ATTR}="dark"] .tf-site-banner:not([data-tf-theme="light"]) .tf-site-banner-btn--muted {
  color: #9ca3af;
}
`

export function ensureStyleTag(id: string, css: string): void {
  if (document.getElementById(id)) return
  const style = document.createElement('style')
  style.id = id
  style.textContent = css
  ;(document.head || document.documentElement).appendChild(style)
}

function parseRgbLuminance(color: string | null | undefined): number | null {
  if (!color) return null
  const m = color.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)/i)
  if (!m) return null
  const alpha = m[4] !== undefined ? Number(m[4]) : 1
  if (alpha === 0) return null
  const r = Number(m[1])
  const g = Number(m[2])
  const b = Number(m[3])
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/**
 * Detect whether the current page is actually rendered in dark mode
 * (based on the page's own theme classes/attributes & background color, NOT OS prefers-color-scheme,
 * so always-light sites like Old Reddit & HN stay crisp even on dark macOS).
 */
export function detectPageTheme(): 'dark' | 'light' {
  const html = document.documentElement
  if (
    html.classList.contains('theme-light') ||
    html.classList.contains('theme--light') ||
    html.classList.contains('__fb-light-mode')
  ) {
    return 'light'
  }
  if (
    html.hasAttribute('dark') ||
    html.classList.contains('dark-mode') ||
    html.classList.contains('theme-dark') ||
    html.classList.contains('theme--dark') ||
    html.classList.contains('theme--dim') ||
    html.classList.contains('__fb-dark-mode')
  ) {
    return 'dark'
  }

  for (const el of [document.body, html]) {
    if (!el) continue
    const bg = getComputedStyle(el).backgroundColor
    const lum = parseRgbLuminance(bg)
    if (lum !== null) {
      return lum < 128 ? 'dark' : 'light'
    }
  }
  return 'light'
}

let themeObserver: MutationObserver | null = null
let themeBodyObserved = false
let themeSynced = false

/** Keep `<html data-tf-page-theme="dark|light">` in sync when the site switches theme dynamically */
export function ensurePageThemeSync(): void {
  const sync = () => {
    const next = detectPageTheme()
    if (document.documentElement.getAttribute(PAGE_THEME_ATTR) !== next) {
      document.documentElement.setAttribute(PAGE_THEME_ATTR, next)
    }
  }
  if (!themeObserver) {
    themeObserver = new MutationObserver(sync)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'dark', 'style', 'data-theme'],
    })
    window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', sync)
    themeSynced = true
    sync()
  }
  if (!themeBodyObserved && document.body) {
    themeBodyObserved = true
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    })
    sync()
  } else if (!themeSynced) {
    themeSynced = true
    sync()
  }
}

export function ensureSiteFilterStyles(): void {
  ensureStyleTag(SITE_FILTER_STYLE_ID, SITE_FILTER_STYLES)
  ensurePageThemeSync()
}

export interface CollapseBannerOptions {
  /** Site-specific CSS class added alongside `.tf-site-banner` */
  className?: string
  /** Force a fixed theme (e.g. 'light' for always-light Hacker News) */
  theme?: 'dark' | 'light'
  badge?: string
  label: string
  author?: string
  showLabel?: string
  collapseLabel?: string
  initialExpanded?: boolean
  feedbackLabel?: string
  feedbackTitle?: string
  onShow: () => void
  onToggleExpand?: (expanded: boolean) => boolean | void
  onFeedback?: () => void
}

export function createCollapseBanner(options: CollapseBannerOptions): HTMLDivElement {
  ensurePageThemeSync()
  const initialExpanded = Boolean(options.initialExpanded)
  const banner = document.createElement('div')
  banner.className = options.className ? `tf-site-banner ${options.className}` : 'tf-site-banner'
  banner.dataset.tfBanner = '1'
  banner.dataset.tfExpanded = initialExpanded ? '1' : '0'
  banner.setAttribute('translate', 'no')
  if (options.theme) {
    banner.dataset.tfTheme = options.theme
  }

  const left = document.createElement('span')
  left.className = 'tf-site-banner-label'

  if (options.badge && options.badge !== 'Rule') {
    const badge = document.createElement('span')
    badge.className = 'tf-site-banner-badge'
    badge.textContent = options.badge
    left.appendChild(badge)
  }

  const text = document.createElement('span')
  text.textContent = options.label
  left.appendChild(text)

  if (options.author) {
    const sep = document.createElement('span')
    sep.className = 'tf-site-banner-sep'
    sep.textContent = '·'
    left.appendChild(sep)

    const authorEl = document.createElement('span')
    authorEl.className = 'tf-site-banner-author'
    authorEl.textContent = `from ${options.author}`
    left.appendChild(authorEl)
  }

  const actions = document.createElement('span')
  actions.className = 'tf-site-banner-actions'

  if (options.feedbackLabel && options.onFeedback) {
    const fbBtn = document.createElement('button')
    fbBtn.type = 'button'
    fbBtn.className = 'tf-site-banner-btn tf-site-banner-btn--muted'
    fbBtn.textContent = options.feedbackLabel
    if (options.feedbackTitle) {
      fbBtn.title = options.feedbackTitle
      fbBtn.setAttribute('aria-description', options.feedbackTitle)
    }
    fbBtn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      options.onFeedback?.()
    })
    actions.appendChild(fbBtn)
  }

  const showLabel = options.showLabel ?? 'Show'
  const collapseLabel = options.collapseLabel ?? 'Collapse'
  const isToggleable = Boolean(options.onToggleExpand)

  const showBtn = document.createElement('button')
  showBtn.type = 'button'
  showBtn.className = 'tf-site-banner-btn'
  showBtn.dataset.tfToggleBtn = '1'
  showBtn.textContent = isToggleable && initialExpanded ? collapseLabel : showLabel
  if (isToggleable) {
    showBtn.setAttribute('aria-expanded', initialExpanded ? 'true' : 'false')
  }
  showBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (options.onToggleExpand) {
      const nextExpanded = banner.dataset.tfExpanded !== '1'
      if (options.onToggleExpand(nextExpanded) === false) return
      const expected = nextExpanded ? '1' : '0'
      if (banner.dataset.tfExpanded !== expected) {
        banner.dataset.tfExpanded = expected
        showBtn.textContent = nextExpanded ? collapseLabel : showLabel
        showBtn.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false')
      }
    } else {
      options.onShow()
    }
  })
  actions.appendChild(showBtn)

  banner.appendChild(left)
  banner.appendChild(actions)
  return banner
}
