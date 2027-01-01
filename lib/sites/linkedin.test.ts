import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileRules, matchCompiledRulesForItem } from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'
import { extractLinkedInPost, linkedinAdapter } from './linkedin'

function mountLinkedInPost(opts?: {
  componentKey?: string
  authorHref?: string
  authorText?: string
  reposterHref?: string
  reposterText?: string
  promoted?: boolean
  text?: string
}) {
  const ck = opts?.componentKey ?? 'update-card-focus123456'
  const authorHref = opts?.authorHref ?? 'https://www.linkedin.com/in/rachelsonghu/'
  const authorText = opts?.authorText ?? 'Rachel Hu • 3rd+'
  const text = opts?.text ?? 'Today we are launching HappyCAD… more'
  const reposterHtml = opts?.reposterHref
    ? `<p><a href="${opts.reposterHref}">${opts.reposterText ?? 'Hudson'}</a> reposted this</p>`
    : ''
  const promotedHtml = opts?.promoted ? '<p>Promoted</p>' : ''

  document.body.innerHTML = `
    <div id="feed">
      <div role="listitem" componentkey="${ck}">
        ${reposterHtml}
        <div>
          <a href="${authorHref}">${authorText}</a>
          ${promotedHtml}
        </div>
        <div data-testid="expandable-text-box">${text}</div>
      </div>
    </div>
  `
  return document.querySelector('[role="listitem"]')!
}

describe('LinkedIn adapter', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('extracts post text, author handle/name, and cleans trailing "… more"', () => {
    const el = mountLinkedInPost()
    const item = extractLinkedInPost(el)
    expect(item).toMatchObject({
      platform: 'linkedin',
      id: 'update-card-focus123456',
      kind: 'post',
      text: 'Today we are launching HappyCAD',
      isPromoted: false,
      author: {
        handle: 'rachelsonghu',
        name: 'Rachel Hu',
      },
    })
  })

  it('picks actual post author instead of reposter when social context header is present', () => {
    const el = mountLinkedInPost({
      reposterHref: 'https://www.linkedin.com/company/hudson/',
      reposterText: 'Hudson',
      authorHref: 'https://www.linkedin.com/in/vera-geng/',
      authorText: 'Vera Geng • 3rd+',
      text: 'Hiring Solution Architect',
    })
    const item = extractLinkedInPost(el)
    expect(item?.author).toEqual({
      handle: 'vera-geng',
      name: 'Vera Geng',
    })
  })

  it('detects Promoted posts and skips non-post recommendation widgets', () => {
    const promotedEl = mountLinkedInPost({ promoted: true, text: 'Download our B2B whitepaper' })
    expect(extractLinkedInPost(promotedEl)?.isPromoted).toBe(true)

    document.body.innerHTML = `
      <div role="listitem" componentkey="update-card-focus-rec">
        <p>Recommended for you</p>
        <a href="https://www.linkedin.com/in/barackobama/">Barack Obama</a>
      </div>
    `
    const widget = document.querySelector('[role="listitem"]')!
    expect(extractLinkedInPost(widget)).toBeNull()
  })

  it('collapses post with card banner and restores on Show', () => {
    const el = mountLinkedInPost({ promoted: true })
    const item = extractLinkedInPost(el)!
    const onExpand = vi.fn(() => linkedinAdapter.clearAction(item))

    linkedinAdapter.applyAction(item, { kind: 'rule', ruleName: 'Hide Ads', action: 'mark' }, { onExpand })

    expect(el.getAttribute('data-tf-hidden')).toBe('1')
    const banner = el.previousElementSibling!
    expect(banner.getAttribute('data-tf-li-banner-for')).toBe('update-card-focus123456')
    expect(banner.textContent).toContain('Hide Ads')
    expect(banner.textContent).toContain('Rachel Hu')

    banner.querySelector('button')!.click()
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(el.getAttribute('data-tf-hidden')).toBeNull()
    expect(document.querySelector('[data-tf-li-banner-for="update-card-focus123456"]')).toBeNull()
  })

  it('matches LinkedIn-scoped rules using post.is_promoted and author.name', () => {
    const el = mountLinkedInPost({ promoted: true })
    const item = extractLinkedInPost(el)!

    const rules: FilterRule[] = [
      {
        id: 'li-ads',
        name: 'No Promoted',
        platform: 'linkedin',
        condition: "post.is_promoted == true && author.name contains 'Rachel'",
        action: 'hide',
        defaultAction: 'hide',
        enabled: true,
        stats: { matched: 0 },
      },
    ]

    const matched = matchCompiledRulesForItem(compileRules(rules), item)
    expect(matched?.id).toBe('li-ads')
  })
})
