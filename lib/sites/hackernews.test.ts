import { describe, it, expect, beforeEach, vi } from 'vitest'
import { extractHnSubmission, extractHnComment, hackerNewsAdapter } from './hackernews'
import { runSiteFilter, type SiteTransport } from './runtime'
import { compileRules, matchCompiledRulesForItem } from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'

describe('Hacker News adapter', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  function mountSubmission() {
    document.body.innerHTML = `
      <table>
        <tbody>
          <tr class="athing submission" id="50568130">
            <td class="title"><span class="rank">1.</span></td>
            <td class="votelinks"></td>
            <td class="title">
              <span class="titleline">
                <a href="https://medium.com/some-post">AI Hype Article</a>
                <span class="sitebit comhead">(<a href="from?site=medium.com"><span class="sitestr">medium.com</span></a>)</span>
              </span>
            </td>
          </tr>
          <tr>
            <td colspan="2"></td>
            <td class="subtext">
              <span class="score" id="score_50568130">42 points</span> by <a href="user?id=alice" class="hnuser">alice</a>
            </td>
          </tr>
          <tr class="spacer" style="height:5px"></tr>
        </tbody>
      </table>
    `
    return document.querySelector('tr.athing.submission')!
  }

  it('extracts submission metadata accurately', () => {
    const tr = mountSubmission()
    const item = extractHnSubmission(tr)
    expect(item).not.toBeNull()
    expect(item).toMatchObject({
      platform: 'hackernews',
      id: '50568130',
      kind: 'post',
      title: 'AI Hype Article',
      text: 'AI Hype Article',
      url: 'https://medium.com/some-post',
      domain: 'medium.com',
      author: { handle: 'alice' },
      score: 42,
    })
  })

  it('collapses submission rows with banner and restores on Show', () => {
    const tr = mountSubmission()
    const sub = tr.nextElementSibling!
    const spacer = sub.nextElementSibling!
    const item = extractHnSubmission(tr)!
    const onExpand = vi.fn(() => hackerNewsAdapter.clearAction(item))

    hackerNewsAdapter.applyAction(item, { kind: 'rule', ruleName: 'No Medium', action: 'mark' }, { onExpand })

    expect(tr.getAttribute('data-tf-hidden')).toBe('1')
    expect(sub.getAttribute('data-tf-hidden')).toBe('1')
    // Spacer row stays visible on collapse so vertical spacing matches native HN
    expect(spacer.getAttribute('data-tf-hidden')).toBeNull()

    const bannerRow = tr.previousElementSibling!
    expect(bannerRow.getAttribute('data-tf-hn-banner-for')).toBe('50568130')
    expect(bannerRow.getAttribute('translate')).toBe('no')
    expect(bannerRow.textContent).toContain('No Medium')
    expect(bannerRow.textContent).toContain('alice')

    const showBtn = bannerRow.querySelector('button')!
    showBtn.click()
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(tr.getAttribute('data-tf-hidden')).toBeNull()
    expect(sub.getAttribute('data-tf-hidden')).toBeNull()
    expect(spacer.getAttribute('data-tf-hidden')).toBeNull()
    expect(document.querySelector('[data-tf-hn-banner-for="50568130"]')).toBeNull()
  })

  it('keeps AI banner with [wrong] and [collapse] when expanding an HN submission and hides duplicate rank', () => {
    const tr = mountSubmission()
    const sub = tr.nextElementSibling!
    const item = extractHnSubmission(tr)!
    let expanded = false
    const decision = {
      kind: 'ai' as const,
      topicId: 'ai_slop',
      topicName: 'AI Slop',
      score: 0.88,
      displayMode: 'collapsed' as const,
    }
    const onFeedback = vi.fn(() => hackerNewsAdapter.clearAction(item))
    const apply = () =>
      hackerNewsAdapter.applyAction(item, decision, {
        initialExpanded: expanded,
        onExpand: () => {
          expanded = true
          apply()
        },
        onToggleExpand: (next) => {
          expanded = next
          apply()
        },
        onFeedback,
      })

    apply()

    const bannerRow = tr.previousElementSibling as HTMLElement
    expect(tr.getAttribute('data-tf-hidden')).toBe('1')
    expect(sub.getAttribute('data-tf-hidden')).toBe('1')
    const [wrongBtn, toggleBtn] = Array.from(bannerRow.querySelectorAll('button'))
    expect(wrongBtn!.textContent).toBe('[wrong]')
    expect(toggleBtn!.textContent).toBe('[show]')
    expect(toggleBtn!.getAttribute('aria-expanded')).toBe('false')
    expect((bannerRow.querySelector('.rank') as HTMLElement).style.visibility).toBe('')

    toggleBtn!.click()
    expect(tr.getAttribute('data-tf-hidden')).toBeNull()
    expect(sub.getAttribute('data-tf-hidden')).toBeNull()
    expect(tr.previousElementSibling).toBe(bannerRow)
    expect(toggleBtn!.textContent).toBe('[collapse]')
    expect(toggleBtn!.getAttribute('aria-expanded')).toBe('true')
    expect((bannerRow.querySelector('.rank') as HTMLElement).style.visibility).toBe('hidden')

    wrongBtn!.click()
    expect(onFeedback).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-tf-hn-banner-for="50568130"]')).toBeNull()
  })

  it('collapses only comment body without hiding sibling child comments', () => {
    document.body.innerHTML = `
      <table>
        <tbody>
          <tr class="athing comtr" id="9001">
            <td>
              <span class="comhead"><a href="user?id=bob" class="hnuser">bob</a></span>
              <div class="comment">
                <div class="commtext c00">Spammy comment content here</div>
                <div class="reply"><a href="reply?id=9001">reply</a></div>
              </div>
            </td>
          </tr>
          <tr class="athing comtr" id="9002">
            <td>
              <span class="comhead"><a href="user?id=carol" class="hnuser">carol</a></span>
              <div class="comment">
                <div class="commtext c00">Helpful nested reply</div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    `
    const parentTr = document.getElementById('9001')!
    const childTr = document.getElementById('9002')!
    const item = extractHnComment(parentTr)!
    expect(item).toMatchObject({
      platform: 'hackernews',
      id: '9001',
      kind: 'comment',
      author: { handle: 'bob' },
      text: 'Spammy comment content here',
    })

    hackerNewsAdapter.applyAction(
      item,
      { kind: 'ai', topicId: 't1', topicName: 'Spam', score: 0.91, displayMode: 'collapsed' },
      { onExpand: () => hackerNewsAdapter.clearAction(item) },
    )

    expect(parentTr.getAttribute('data-tf-hidden')).toBeNull()
    expect(parentTr.querySelector('.commtext')!.getAttribute('data-tf-hidden')).toBe('1')
    expect(childTr.getAttribute('data-tf-hidden')).toBeNull()
    expect(childTr.querySelector('.commtext')!.getAttribute('data-tf-hidden')).toBeNull()
  })

  it('matches HN-scoped rules and ignores X-scoped rules', () => {
    const tr = mountSubmission()
    const item = extractHnSubmission(tr)!
    const rules: FilterRule[] = [
      {
        id: 'r-x',
        platform: 'x',
        name: 'X rule',
        enabled: true,
        condition: "post.domain contains 'medium.com'",
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
      {
        id: 'r-hn',
        platform: 'hackernews',
        name: 'HN Medium filter',
        enabled: true,
        condition: "post.domain contains 'medium.com' && post.points < 100",
        action: 'mark',
        defaultAction: 'mark',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    const matched = matchCompiledRulesForItem(compiled, item)
    expect(matched?.id).toBe('r-hn')
  })

  it('extracts HN author from user?id links even without .hnuser class and ignores links inside commtext', () => {
    document.body.innerHTML = `
      <table>
        <tbody>
          <tr class="athing submission" id="50702056">
            <td class="title"><span class="rank"></span></td>
            <td class="votelinks"></td>
            <td class="title"><span class="titleline"><a href="https://example.com">How tech lost its dream job status</a></span></td>
          </tr>
          <tr>
            <td colspan="2"></td>
            <td class="subtext"><span class="subline"><span class="score">95 points</span> by <a href="user?id=ra0x3">ra0x3</a></span></td>
          </tr>
          <tr class="athing comtr" id="50703764">
            <td>
              <span class="comhead"><a href="user?id=Loquebantur">Loquebantur</a></span>
              <div class="comment">
                <div class="commtext c00">See <a href="user?id=someone_else">someone_else</a> for context.</div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    `
    expect(extractHnSubmission(document.getElementById('50702056')!)?.author.handle).toBe('ra0x3')
    expect(extractHnComment(document.getElementById('50703764')!)?.author.handle).toBe('Loquebantur')
  })

  it('keeps [show]/[collapse] working across BFCache round-trip (beforeunload + persisted pagehide/pageshow) and does not lie after real unload', async () => {
    document.body.innerHTML = `
      <table>
        <tbody id="hn-comments">
          <tr class="athing comtr" id="50703764" style="display:block;height:40px;">
            <td>
              <span class="comhead"><a href="user?id=Loquebantur">Loquebantur</a></span>
              <div class="comment">
                <div class="commtext c00">You acquiesce to a state of helplessness and give yourself over to the market balance.</div>
                <div class="reply"><a href="reply?id=50703764">reply</a></div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    `

    const aiConfig = {
      defaultDisplayMode: 'collapsed' as const,
      hasProvider: true,
      providerKind: 'shared-server' as const,
      topicsSignature: 'sig-hn-v1',
      topics: [{ id: 'rage_bait', name: 'Rage Bait & Drama', enabled: true, threshold: 0.75 }],
    }
    const transport: SiteTransport = {
      getInitData: vi.fn(async () => ({
        rules: [],
        stats: { totalScanned: 0, totalMarked: 0, totalHidden: 0, totalBlocked: 0 },
        enabled: true,
        aiConfig,
      })),
      getMergedRules: async () => [],
      getFilterEnabled: async () => true,
      getAiConfig: async () => aiConfig,
      classifyTweetsAi: vi.fn<SiteTransport['classifyTweetsAi']>(async (input) => {
        const items = Array.isArray(input) ? input : input.items
        return {
          results: Object.fromEntries(items.map((it) => [it.id, { rage_bait: 0.77 }])),
        }
      }),
      reportAiFeedback: async () => {},
      saveAiMatchStats: async () => {},
      incrementSiteStats: async () => {},
      onDataChanged: () => {},
    }

    const stop = runSiteFilter(hackerNewsAdapter, transport, {
      inViewportDwellMs: 10,
      urgentFlushDelayMs: 10,
    })

    await new Promise((r) => setTimeout(r, 120))

    const tr = document.getElementById('50703764')!
    const commText = tr.querySelector('.commtext')!
    const replyEl = tr.querySelector('.reply')!
    const banner = tr.querySelector<HTMLElement>('[data-tf-hn-banner-for="50703764"]')!
    const toggleBtn = banner.querySelector<HTMLButtonElement>('button[data-tf-toggle-btn="1"]')!

    expect(banner.textContent).toContain('Loquebantur')
    expect(commText.getAttribute('data-tf-hidden')).toBe('1')
    expect(replyEl.getAttribute('data-tf-hidden')).toBe('1')
    expect(toggleBtn.textContent).toBe('[show]')

    // Simulate Chrome navigating away into BFCache (beforeunload + persisted pagehide) and returning (persisted pageshow)
    window.dispatchEvent(new Event('beforeunload'))
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    await new Promise((r) => setTimeout(r, 40))

    // Clicking [show] after BFCache restore must reveal the original comment body and reply link
    toggleBtn.click()
    expect(commText.getAttribute('data-tf-hidden')).toBeNull()
    expect(replyEl.getAttribute('data-tf-hidden')).toBeNull()
    expect(banner.dataset.tfExpanded).toBe('1')
    expect(toggleBtn.textContent).toBe('[collapse]')
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')

    // Clicking [collapse] re-hides cleanly
    toggleBtn.click()
    expect(commText.getAttribute('data-tf-hidden')).toBe('1')
    expect(replyEl.getAttribute('data-tf-hidden')).toBe('1')
    expect(banner.dataset.tfExpanded).toBe('0')
    expect(toggleBtn.textContent).toBe('[show]')

    // MutationObserver must still be alive after BFCache restore
    const tbody = document.getElementById('hn-comments')!
    tbody.insertAdjacentHTML(
      'beforeend',
      `<tr class="athing comtr" id="50709999" style="display:block;height:40px;">
        <td>
          <span class="comhead"><a href="user?id=newuser">newuser</a></span>
          <div class="comment">
            <div class="commtext c00">Another inflammatory comment added after BFCache restore.</div>
          </div>
        </td>
      </tr>`,
    )
    await new Promise((r) => setTimeout(r, 120))
    expect(document.getElementById('50709999')!.querySelector('.commtext')!.getAttribute('data-tf-hidden')).toBe('1')

    // Non-persisted pagehide genuinely unloads and disposes the runtime; subsequent clicks must not falsely flip UI
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }))
    toggleBtn.click()
    expect(commText.getAttribute('data-tf-hidden')).toBe('1')
    expect(banner.dataset.tfExpanded).toBe('0')
    expect(toggleBtn.textContent).toBe('[show]')
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')

    stop()
  })
})
