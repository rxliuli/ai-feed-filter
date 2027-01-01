import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileRules, matchCompiledRulesForItem } from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'
import { parseSubstackApiResponse, SubstackItemCache } from './substack-api'
import { createSubstackAdapter, extractSubstackItem, substackAdapter } from './substack'

function mountSubstackNote(opts?: {
  handle?: string
  name?: string
  noteId?: string
  paragraphs?: string[]
  externalUrl?: string
  hasTopBorder?: boolean
}) {
  const handle = opts?.handle ?? 'chamath'
  const name = opts?.name ?? 'Chamath Palihapitiya'
  const noteId = opts?.noteId ?? 'c-391760501'
  const paragraphs = opts?.paragraphs ?? ['Anthropic opened at a ~$2T valuation.', 'We just released a Deep Dive.']
  const borderStyle =
    opts?.hasTopBorder === false ? 'border-top: 0px none;' : 'border-top: 1px solid rgba(255, 255, 255, 0.1);'
  const extHtml = opts?.externalUrl ? `<p><a href="${opts.externalUrl}">Read more</a></p>` : ''

  document.body.innerHTML = `
    <div id="feed">
      <div role="article" aria-label="Note" style="${borderStyle}">
        <div>
          <a href="/@${handle}?utm_source=substack-feed-item"></a>
          <a href="https://substack.com/@${handle}">${name}</a>
          <a href="/@${handle}/note/${noteId}">15h</a>
        </div>
        <div class="ProseMirror FeedProseMirror">
          ${paragraphs.map((p) => `<p>${p}</p>`).join('')}
          ${extHtml}
        </div>
      </div>
    </div>
  `
  return document.querySelector('[role="article"]')!
}

describe('Substack Notes adapter', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('extracts Note id, author handle/name, text, url, and external domain', () => {
    const el = mountSubstackNote({ externalUrl: 'https://research.socialcapital.com/deep-dive' })
    const item = extractSubstackItem(el)
    expect(item).toMatchObject({
      platform: 'substack',
      id: 'c-391760501',
      kind: 'post',
      text: 'Anthropic opened at a ~$2T valuation.\nWe just released a Deep Dive.\nRead more',
      url: 'https://substack.com/@chamath/note/c-391760501',
      domain: 'research.socialcapital.com',
      author: {
        handle: 'chamath',
        name: 'Chamath Palihapitiya',
      },
    })
  })

  it('extracts shared newsletter Post cards in the feed', () => {
    document.body.innerHTML = `
      <div role="article" aria-label="Post">
        <a href="https://substack.com/@detoxhealguide">Organ Vitality Detox</a>
        <a href="https://organdetox.substack.com/p/cancer-isnt-bad-luck">Cancer isn't bad luck</a>
      </div>
    `
    const el = document.querySelector('[role="article"]')!
    const item = extractSubstackItem(el)
    expect(item).toMatchObject({
      platform: 'substack',
      id: 'p:cancer-isnt-bad-luck',
      text: "Cancer isn't bad luck",
      domain: 'organdetox.substack.com',
      author: {
        handle: 'detoxhealguide',
        name: 'Organ Vitality Detox',
      },
    })
  })

  it('parses Substack reader feed & replies API payloads and enriches DOM items', () => {
    const cache = new SubstackItemCache()
    const count = cache.ingestResponse({
      items: [
        {
          entity_key: 'c-391259097',
          type: 'comment',
          context: {
            type: 'note',
            users: [{ id: 6308090, name: 'Polymath Investor', handle: 'polymathinvestor', bestseller_tier: 100 }],
          },
          comment: {
            id: 391259097,
            body: 'Full untruncated note body from AJAX API',
            reaction_count: 88,
          },
        },
      ],
      commentBranches: [
        {
          comment: {
            id: 342646688,
            name: 'Kevin',
            body: 'Thank you. Your research is impeccable.',
          },
          reaction_count: 24,
        },
      ],
    })
    expect(count).toBe(2)

    const el = mountSubstackNote({ handle: 'polymathinvestor', noteId: 'c-391259097', paragraphs: ['Truncated...'] })
    const item = extractSubstackItem(el, cache)
    expect(item).toMatchObject({
      id: 'c-391259097',
      text: 'Full untruncated note body from AJAX API',
      score: 88,
      author: {
        handle: 'polymathinvestor',
        name: 'Polymath Investor',
        verified: true,
      },
    })

    const replies = parseSubstackApiResponse({
      commentBranches: [
        {
          comment: { id: 342646688, name: 'Kevin', body: 'Thank you. Your research is impeccable.' },
          reaction_count: 24,
        },
      ],
    })
    expect(replies[0]).toMatchObject({
      id: 'c-342646688',
      kind: 'comment',
      authorName: 'Kevin',
      text: 'Thank you. Your research is impeccable.',
      likeCount: 24,
    })
  })

  it('observes and collapses detail-page comments without role="article" and keeps sibling replies visible', () => {
    document.body.innerHTML = `
      <div class="branch">
        <div class="comment-1">
          <div>
            <a href="/profile/102749871-kevin">Kevin</a>
            <a href="/profile/102749871-kevin/note/c-342646688">2mo</a>
          </div>
          <div class="ProseMirror FeedProseMirror"><p>Thank you. Your research is impeccable.</p></div>
        </div>
        <div class="comment-2">
          <div>
            <a href="/@alice">Alice</a>
            <a href="/@alice/note/c-342646999">1mo</a>
          </div>
          <div class="ProseMirror FeedProseMirror"><p>Agreed!</p></div>
        </div>
      </div>
    `

    const received: any[] = []
    const adapter = createSubstackAdapter()
    const stop = adapter.observe((items) => received.push(...items))
    stop()

    expect(received).toHaveLength(2)
    expect(received[0]).toMatchObject({
      id: 'c-342646688',
      kind: 'comment',
      text: 'Thank you. Your research is impeccable.',
      author: { handle: '102749871-kevin', name: 'Kevin' },
    })

    adapter.applyAction(received[0], { kind: 'rule', ruleName: 'No Thanks', action: 'mark' }, { onExpand: () => {} })
    expect(document.querySelector('.comment-1')!.getAttribute('data-tf-hidden')).toBe('1')
    expect(document.querySelector('.comment-2')!.getAttribute('data-tf-hidden')).toBeNull()
  })

  it('collapses Note with banner preserving top border state and restores on Show', () => {
    const el = mountSubstackNote({ hasTopBorder: false })
    const item = extractSubstackItem(el)!
    const onExpand = vi.fn(() => substackAdapter.clearAction(item))

    substackAdapter.applyAction(item, { kind: 'rule', ruleName: 'No Deep Dives', action: 'mark' }, { onExpand })

    expect(el.getAttribute('data-tf-hidden')).toBe('1')
    const banner = el.previousElementSibling!
    expect(banner.getAttribute('data-tf-substack-banner-for')).toBe('c-391760501')
    expect(banner.getAttribute('data-tf-no-top-border')).toBe('1')
    expect(banner.textContent).toContain('No Deep Dives')
    expect(banner.textContent).toContain('Chamath Palihapitiya')

    banner.querySelector('button')!.click()
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(el.getAttribute('data-tf-hidden')).toBeNull()
    expect(document.querySelector('[data-tf-substack-banner-for="c-391760501"]')).toBeNull()
  })

  it('matches Substack-scoped rules and ignores other platforms', () => {
    const el = mountSubstackNote({ paragraphs: ['Subscribe to my paid newsletter now!'] })
    const item = extractSubstackItem(el)!

    const rules: FilterRule[] = [
      {
        id: 'x-only',
        name: 'X Only',
        platform: 'x',
        condition: "post.text contains 'subscribe'",
        action: 'hide',
        defaultAction: 'hide',
        enabled: true,
        stats: { matched: 0 },
      },
      {
        id: 'substack-rule',
        name: 'No Subscribe Pitch',
        platform: 'substack',
        condition: "post.text contains 'subscribe' && author.handle == 'chamath'",
        action: 'mark',
        defaultAction: 'mark',
        enabled: true,
        stats: { matched: 0 },
      },
    ]

    const matched = matchCompiledRulesForItem(compileRules(rules), item)
    expect(matched?.id).toBe('substack-rule')
  })
})
