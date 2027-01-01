import { describe, it, expect, beforeEach, vi } from 'vitest'
import { extractShredditPost, extractShredditComment, redditAdapter } from './reddit'
import { runSiteFilter, type SiteTransport } from './runtime'
import { getFeedItemAiText, getFeedItemCoreText } from './types'
import { shouldSendTextToAi } from '@/lib/ai/evaluate'
import { compileRules, matchCompiledRulesForItem } from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'

describe('Reddit adapter', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('extracts Shreddit post and ad post attributes', () => {
    document.body.innerHTML = `
      <div id="feed">
        <article>
          <shreddit-post
            id="t3_1y0aow0"
            post-title="PostgreSQL 19 Released!"
            author="jskatz05"
            subreddit-prefixed-name="r/programming"
            domain="postgresql.org"
            score="537"
            permalink="/r/programming/comments/1y0aow0/postgresql_19_released/"
          >
            <div slot="text-body">Major release with new features.</div>
          </shreddit-post>
        </article>
        <article>
          <shreddit-ad-post id="t3_ad_1" post-title="Buy Crypto Now" author="ad_account" domain="crypto.example"></shreddit-ad-post>
        </article>
      </div>
    `
    const postEl = document.querySelector('shreddit-post')!
    const adEl = document.querySelector('shreddit-ad-post')!

    expect(extractShredditPost(postEl)).toMatchObject({
      platform: 'reddit',
      id: 't3_1y0aow0',
      kind: 'post',
      title: 'PostgreSQL 19 Released!',
      text: 'Major release with new features.',
      author: { handle: 'jskatz05' },
      community: 'programming',
      domain: 'postgresql.org',
      score: 537,
      isPromoted: false,
    })

    expect(extractShredditPost(adEl)).toMatchObject({
      platform: 'reddit',
      id: 't3_ad_1',
      isPromoted: true,
    })
  })

  it('collapses outer article for Shreddit post and restores on Show', () => {
    document.body.innerHTML = `
      <div id="feed">
        <article id="art-1">
          <shreddit-post id="t3_abc" post-title="Crypto Pump" author="shill" subreddit-prefixed-name="r/crypto" score="5"></shreddit-post>
        </article>
      </div>
    `
    const article = document.getElementById('art-1')!
    const postEl = document.querySelector('shreddit-post')!
    const item = extractShredditPost(postEl)!
    const onExpand = vi.fn(() => redditAdapter.clearAction(item))

    redditAdapter.applyAction(item, { kind: 'rule', ruleName: 'No Crypto', action: 'mark' }, { onExpand })

    expect(article.getAttribute('data-tf-hidden')).toBe('1')
    const banner = article.previousElementSibling!
    expect(banner.getAttribute('data-tf-reddit-banner-for')).toBe('t3_abc')

    banner.querySelector('button')!.click()
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(article.getAttribute('data-tf-hidden')).toBeNull()
    expect(document.querySelector('[data-tf-reddit-banner-for="t3_abc"]')).toBeNull()
  })

  it('collapses only comment slot without hiding nested child shreddit-comment replies', () => {
    document.body.innerHTML = `
      <shreddit-comment thingid="t1_parent" author="troll" score="-3">
        <div slot="comment">Offensive parent comment</div>
        <shreddit-comment thingid="t1_child" author="helper" score="25">
          <div slot="comment">Thoughtful nested reply</div>
        </shreddit-comment>
      </shreddit-comment>
    `
    const parentEl = document.querySelector('shreddit-comment[thingid="t1_parent"]')!
    const childEl = document.querySelector('shreddit-comment[thingid="t1_child"]')!
    const item = extractShredditComment(parentEl)!

    redditAdapter.applyAction(
      item,
      { kind: 'rule', ruleName: 'Hide trolls', action: 'mark' },
      { onExpand: () => redditAdapter.clearAction(item) },
    )

    expect(parentEl.getAttribute('data-tf-hidden')).toBeNull()
    expect(parentEl.querySelector(':scope > [slot="comment"]')!.getAttribute('data-tf-hidden')).toBe('1')
    expect(childEl.getAttribute('data-tf-hidden')).toBeNull()
    expect(childEl.querySelector(':scope > [slot="comment"]')!.getAttribute('data-tf-hidden')).toBeNull()
  })

  it('observes dynamically appended page-2 faceplate-batch posts via MutationObserver', async () => {
    const seen: string[] = []
    const stop = redditAdapter.observe((items) => {
      for (const item of items) seen.push(item.id)
    })

    const batch = document.createElement('faceplate-batch')
    batch.innerHTML = `
      <article>
        <shreddit-post id="t3_page2_1" post-title="Page 2 AJAX Post" author="bob" subreddit-prefixed-name="r/programming" score="12"></shreddit-post>
      </article>
    `
    document.body.appendChild(batch)

    await new Promise((r) => setTimeout(r, 120))
    stop()
    expect(seen).toContain('t3_page2_1')
  })

  it('evaluates Reddit expression rules (subreddit without r/ prefix and case-insensitive, promoted, author)', () => {
    document.body.innerHTML = `
      <shreddit-post id="t3_999" post-title="Free airdrop" author="Scammer99" subreddit-prefixed-name="r/Chrome_Extensions" score="2"></shreddit-post>
    `
    const item = extractShredditPost(document.querySelector('shreddit-post')!)!
    expect(item.community).toBe('chrome_extensions')
    const rules: FilterRule[] = [
      {
        id: 'r-reddit',
        platform: 'reddit',
        name: 'Chrome Extensions sub',
        enabled: true,
        condition: "post.subreddit == 'chrome_extensions' && post.score < 10",
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
    ]
    const matched = matchCompiledRulesForItem(compileRules(rules), item)
    expect(matched?.id).toBe('r-reddit')
  })

  it('collapses matched nested <shreddit-comment> via runSiteFilter without MutationObserver loop and keeps banner idempotent', async () => {
    document.body.innerHTML = `
      <div id="thread" style="width:700px;">
        <shreddit-comment thingid="t1_hit" author="alice" score="12">
          <div slot="comment" id="hit-body" style="height:64px;">You can complain towards your government who says this is mandatory.</div>
          <shreddit-comment thingid="t1_pass" author="bob" score="5">
            <div slot="comment" id="pass-body" style="height:48px;">Normal technical reply about exporting local data.</div>
          </shreddit-comment>
        </shreddit-comment>
      </div>
    `

    const hitComment = document.querySelector('shreddit-comment[thingid="t1_hit"]')!
    let commentMutations = 0
    const watcher = new MutationObserver((records) => {
      commentMutations += records.length
    })
    watcher.observe(hitComment, { childList: true, subtree: true })

    const reportAiFeedback = vi.fn(async () => {})
    const transport: SiteTransport = {
      getInitData: async () => ({
        rules: [],
        stats: { totalScanned: 0, totalMarked: 0, totalHidden: 0, totalBlocked: 0 },
        enabled: true,
        aiConfig: {
          defaultDisplayMode: 'collapsed',
          hasProvider: true,
          providerKind: 'byok',
          topicsSignature: 'sig-v1',
          topics: [{ id: 'politics', name: 'Politics', enabled: true, threshold: 0.75 }],
        },
      }),
      getMergedRules: async () => [],
      getFilterEnabled: async () => true,
      getAiConfig: async () => ({
        defaultDisplayMode: 'collapsed',
        hasProvider: true,
        providerKind: 'byok',
        topicsSignature: 'sig-v1',
        topics: [{ id: 'politics', name: 'Politics', enabled: true, threshold: 0.75 }],
      }),
      classifyTweetsAi: async () => ({
        results: {
          'reddit:t1_hit': { politics: 0.91 },
          'reddit:t1_pass': { politics: 0.04 },
        },
      }),
      reportAiFeedback,
      saveAiMatchStats: async () => {},
      incrementSiteStats: async () => {},
      onDataChanged: () => {},
    }

    const stop = runSiteFilter(redditAdapter, transport, {
      inViewportDwellMs: 10,
      urgentFlushDelayMs: 10,
    })

    await new Promise((r) => setTimeout(r, 120))

    const hitBody = document.getElementById('hit-body')!
    const passBody = document.getElementById('pass-body')!
    expect(hitBody.getAttribute('data-tf-hidden')).toBe('1')
    expect(passBody.getAttribute('data-tf-hidden')).toBeNull()
    const banner = hitBody.previousElementSibling as HTMLElement | null
    expect(banner?.getAttribute('data-tf-reddit-banner-for')).toBe('t1_hit')
    expect(commentMutations).toBeLessThan(6)

    // Unrelated DOM mutation inside collapsed comment keeps banner identity intact
    const hovercard = document.createElement('div')
    hovercard.className = 'reddit-hovercard'
    hitComment.appendChild(hovercard)
    await new Promise((r) => setTimeout(r, 40))
    expect(hitBody.previousElementSibling).toBe(banner)

    // Clicking Show reveals comment while keeping the same banner (Collapse + Wrong) so users can inspect before marking Wrong
    const wrongBtn = banner!.querySelectorAll('button')[0]!
    const toggleBtn = banner!.querySelectorAll('button')[1]!
    expect(toggleBtn.textContent).toBe('Show')
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')

    toggleBtn.click()
    await new Promise((r) => setTimeout(r, 30))
    expect(hitBody.getAttribute('data-tf-hidden')).toBeNull()
    expect(hitBody.previousElementSibling).toBe(banner)
    expect(toggleBtn.textContent).toBe('Collapse')
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true')

    // Clicking Collapse re-hides the comment cleanly without recreating the banner
    toggleBtn.click()
    await new Promise((r) => setTimeout(r, 30))
    expect(hitBody.getAttribute('data-tf-hidden')).toBe('1')
    expect(hitBody.previousElementSibling).toBe(banner)
    expect(toggleBtn.textContent).toBe('Show')
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false')

    // Expand again and click Wrong -> restores comment, removes banner, and reports wasExpanded=true with full metadata
    toggleBtn.click()
    await new Promise((r) => setTimeout(r, 20))
    wrongBtn.click()
    await new Promise((r) => setTimeout(r, 30))
    expect(hitBody.getAttribute('data-tf-hidden')).toBeNull()
    expect(hitComment.querySelector('[data-tf-reddit-banner-for="t1_hit"]')).toBeNull()
    expect(reportAiFeedback).toHaveBeenCalledWith({
      topicId: 'politics',
      tweetText: 'You can complain towards your government who says this is mandatory.',
      aiText: 'You can complain towards your government who says this is mandatory.',
      platform: 'reddit',
      score: 0.91,
      threshold: 0.75,
      wasExpanded: true,
    })

    stop()
    watcher.disconnect()
  })

  it('attaches [r/subreddit] and parent thread title to AI text without inflating short-text gating', () => {
    document.body.innerHTML = `
      <shreddit-post id="t3_ctx" post-title="New Avengers Trailer Discussion" author="op" subreddit-prefixed-name="r/MarvelStudios">
        <div slot="text-body">What did everyone think?</div>
      </shreddit-post>
      <shreddit-comment thingid="t1_ctx_long" author="fan">
        <div slot="comment">He definitely dies in the post-credit scene!</div>
      </shreddit-comment>
      <shreddit-comment thingid="t1_ctx_short" author="lurker">
        <div slot="comment">ok</div>
      </shreddit-comment>
    `

    const post = extractShredditPost(document.querySelector('shreddit-post')!)!
    expect(getFeedItemAiText(post)).toBe('[r/marvelstudios] New Avengers Trailer Discussion\nWhat did everyone think?')

    const longComment = extractShredditComment(document.querySelector('shreddit-comment[thingid="t1_ctx_long"]')!)!
    expect(longComment.community).toBe('marvelstudios')
    expect(longComment.contextTitle).toBe('New Avengers Trailer Discussion')
    expect(getFeedItemAiText(longComment)).toBe(
      '[r/marvelstudios | New Avengers Trailer Discussion]\nHe definitely dies in the post-credit scene!',
    )

    const shortComment = extractShredditComment(document.querySelector('shreddit-comment[thingid="t1_ctx_short"]')!)!
    expect(getFeedItemCoreText(shortComment)).toBe('ok')
    expect(shouldSendTextToAi(getFeedItemCoreText(shortComment))).toBe(false)
  })
})
