import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileRules, matchCompiledRulesForItem } from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'
import { extractThreadsPost, threadsAdapter } from './threads'

function mountThreadsPost(opts?: {
  handle?: string
  code?: string
  text?: string
  verified?: boolean
  hasTopBorder?: boolean
}) {
  const handle = opts?.handle ?? 'yabarin'
  const code = opts?.code ?? 'Df7cc-UI5ZQ'
  const text = opts?.text ?? 'Autumn leaves in Nagano'
  const verifiedSvg = opts?.verified ? '<svg aria-label="Verified"></svg>' : ''
  const borderStyle =
    opts?.hasTopBorder === false ? 'border-top: 0px solid transparent;' : 'border-top: 0.5px solid rgba(0,0,0,0.12);'
  document.body.innerHTML = `
    <div id="feed">
      <div data-pressable-container="true" style="${borderStyle}">
        <div>
          <a href="/@${handle}"><span dir="auto">${handle}</span></a>
          ${verifiedSvg}
          <a href="/@${handle}/post/${code}"><time title="Nov 19, 2026">16h</time></a>
        </div>
        <div>
          <span dir="auto">${text}</span>
          <div role="button"><span dir="auto">Translate</span></div>
        </div>
        <div>
          <button><span dir="auto">42</span></button>
        </div>
      </div>
    </div>
  `
  return document.querySelector('[data-pressable-container="true"]')!
}

describe('Threads adapter', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('extracts post id, author handle, verified flag, and text without UI noise', () => {
    const el = mountThreadsPost({ verified: true, text: 'Shipping multi-platform filter today!' })
    const item = extractThreadsPost(el)
    expect(item).toMatchObject({
      platform: 'threads',
      id: 'Df7cc-UI5ZQ',
      kind: 'post',
      text: 'Shipping multi-platform filter today!',
      url: 'https://www.threads.com/@yabarin/post/Df7cc-UI5ZQ',
      author: {
        handle: 'yabarin',
        verified: true,
      },
    })
  })

  it('collapses post with banner preserving top border state and restores on Show', () => {
    const el = mountThreadsPost({ hasTopBorder: false })
    const item = extractThreadsPost(el)!
    const onExpand = vi.fn(() => threadsAdapter.clearAction(item))

    threadsAdapter.applyAction(item, { kind: 'rule', ruleName: 'No Spam', action: 'mark' }, { onExpand })

    expect(el.getAttribute('data-tf-hidden')).toBe('1')
    const banner = el.previousElementSibling!
    expect(banner.getAttribute('data-tf-threads-banner-for')).toBe('Df7cc-UI5ZQ')
    expect(banner.getAttribute('data-tf-no-top-border')).toBe('1')
    expect(banner.textContent).toContain('No Spam')
    expect(banner.textContent).toContain('@yabarin')

    banner.querySelector('button')!.click()
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(el.getAttribute('data-tf-hidden')).toBeNull()
    expect(document.querySelector('[data-tf-threads-banner-for="Df7cc-UI5ZQ"]')).toBeNull()
  })

  it('matches Threads-scoped rules and ignores other platforms', () => {
    const el = mountThreadsPost({ text: 'Free crypto giveaway now' })
    const item = extractThreadsPost(el)!

    const rules: FilterRule[] = [
      {
        id: 'x-only',
        name: 'X Only',
        platform: 'x',
        condition: "post.text contains 'giveaway'",
        action: 'hide',
        defaultAction: 'hide',
        enabled: true,
        stats: { matched: 0 },
      },
      {
        id: 'threads-rule',
        name: 'Threads Giveaway',
        platform: 'threads',
        condition: "post.text contains 'giveaway' && author.handle == 'yabarin'",
        action: 'mark',
        defaultAction: 'mark',
        enabled: true,
        stats: { matched: 0 },
      },
    ]

    const matched = matchCompiledRulesForItem(compileRules(rules), item)
    expect(matched?.id).toBe('threads-rule')
  })
})
