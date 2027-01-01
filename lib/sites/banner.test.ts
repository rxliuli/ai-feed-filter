import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createCollapseBanner, syncBannerExpandedState } from './banner'
import { getOrCreateContainer, removeContainer } from '../ui/toast'
import { showBlockToast } from '../api/block-toast'

describe('Injected UI elements translate="no"', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    removeContainer()
  })

  it('marks site collapse banner with translate="no"', () => {
    const banner = createCollapseBanner({
      badge: 'AI',
      label: 'Crypto, NFT & Web3 (91%)',
      onShow: () => {},
    })
    expect(banner.getAttribute('translate')).toBe('no')
  })

  it('supports toggleable Show/Collapse with aria-expanded and Wrong aria-description', () => {
    const states: boolean[] = []
    let feedbackClicks = 0
    const banner = createCollapseBanner({
      badge: 'AI',
      label: 'Politics (92%)',
      feedbackLabel: 'Wrong',
      feedbackTitle: 'Not Politics — restore post and teach AI not to flag similar posts',
      onShow: () => {},
      onToggleExpand: (expanded) => {
        states.push(expanded)
      },
      onFeedback: () => {
        feedbackClicks++
      },
    })

    const [wrongBtn, toggleBtn] = Array.from(banner.querySelectorAll('button'))
    expect(wrongBtn!.getAttribute('aria-description')).toBe(
      'Not Politics — restore post and teach AI not to flag similar posts',
    )
    expect(toggleBtn!.textContent).toBe('Show')
    expect(toggleBtn!.getAttribute('aria-expanded')).toBe('false')
    expect(banner.dataset.tfExpanded).toBe('0')

    toggleBtn!.click()
    expect(toggleBtn!.textContent).toBe('Collapse')
    expect(toggleBtn!.getAttribute('aria-expanded')).toBe('true')
    expect(banner.dataset.tfExpanded).toBe('1')

    toggleBtn!.click()
    expect(toggleBtn!.textContent).toBe('Show')
    expect(toggleBtn!.getAttribute('aria-expanded')).toBe('false')
    expect(states).toEqual([true, false])

    wrongBtn!.click()
    expect(feedbackClicks).toBe(1)
  })

  it('stays in sync with external syncBannerExpandedState updates and does not flip UI when onToggleExpand returns false', () => {
    const states: boolean[] = []
    let allowToggle = true
    const banner = createCollapseBanner({
      badge: '[AI]',
      label: 'Rage Bait & Drama (77%)',
      showLabel: '[show]',
      collapseLabel: '[collapse]',
      onShow: () => {},
      onToggleExpand: (expanded) => {
        if (!allowToggle) return false
        states.push(expanded)
      },
    })

    const toggleBtn = banner.querySelector<HTMLButtonElement>('button[data-tf-toggle-btn="1"]')!
    toggleBtn.click()
    expect(banner.dataset.tfExpanded).toBe('1')
    expect(toggleBtn.textContent).toBe('[collapse]')

    // External state reset (e.g. AI topics changed -> aiExpandedIds cleared) must not leave stale closure state
    syncBannerExpandedState(banner, false, '[show]', '[collapse]')
    expect(banner.dataset.tfExpanded).toBe('0')
    expect(toggleBtn.textContent).toBe('[show]')

    // Next click must request expanding (true), not collapsing (false)
    toggleBtn.click()
    expect(states).toEqual([true, true])
    expect(banner.dataset.tfExpanded).toBe('1')
    expect(toggleBtn.textContent).toBe('[collapse]')

    // When onToggleExpand rejects (returns false), UI must not falsely flip
    allowToggle = false
    toggleBtn.click()
    expect(states).toEqual([true, true])
    expect(banner.dataset.tfExpanded).toBe('1')
    expect(toggleBtn.textContent).toBe('[collapse]')
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')
  })

  it('marks toast container and block toast with translate="no"', () => {
    const container = getOrCreateContainer()
    expect(container.getAttribute('translate')).toBe('no')

    const dismiss = showBlockToast(
      { userId: '1', username: 'spammer', displayName: 'Spammer' },
      'Crypto Spam',
      5000,
      () => {},
    )
    const toast = container.querySelector('.tf-block-toast')
    expect(toast).not.toBeNull()
    expect(toast!.getAttribute('translate')).toBe('no')
    dismiss()
  })
})
