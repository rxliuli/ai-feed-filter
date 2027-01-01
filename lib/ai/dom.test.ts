import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  ACTION_ATTR,
  AI_BANNER_ATTR,
  AI_DOM_STYLES,
  AI_MODE_ATTR,
  PREHYDRATE_ACTION_ATTR,
  PREHYDRATE_LABEL_ATTR,
  PREVIEW_ATTR,
  QUOTE_CARD_ATTR,
  TWEET_ROOT_ATTR,
  applyAiAction,
  applyCollapsedBanner,
} from './dom'
import { TweetDataCache, extractTweetFromDOM, findQuoteCardElements } from '@/lib/extract/tweet'
import { decodeRelayTweetId } from '@/lib/extract/relay-store'
import { BRIDGE_PING_EVENT, BRIDGE_READY_EVENT, waitForBridge } from '@/lib/event-message'

describe('AI Twitter Filter DOM injection', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('marks injected collapse banner with translate="no"', () => {
    const article = document.createElement('article')
    article.innerHTML = '<div data-testid="tweetText">Some crypto tweet</div>'
    document.body.appendChild(article)

    applyAiAction(
      article,
      {
        topicId: 'crypto',
        topicName: 'Crypto, NFT & Web3',
        score: 0.91,
        displayMode: 'collapsed',
      },
      {
        username: 'saltyAom',
        tweetText: 'Some crypto tweet',
        onNotTopic: () => {},
      },
    )

    const banner = article.querySelector(`[${AI_BANNER_ATTR}]`)
    expect(banner).not.toBeNull()
    expect(banner!.getAttribute('translate')).toBe('no')
  })

  it('stops click/pointer/mouse/key propagation (including capture phase) from quote card banners to parent role="link"', () => {
    const quoteCard = document.createElement('div')
    quoteCard.setAttribute('role', 'link')
    quoteCard.setAttribute('tabindex', '0')
    quoteCard.setAttribute(QUOTE_CARD_ATTR, '1')
    quoteCard.innerHTML = '<div data-testid="tweetText">Quoted bait</div>'
    document.body.appendChild(quoteCard)

    const parentClick = vi.fn()
    const parentClickCapture = vi.fn()
    const parentPointerDown = vi.fn()
    const parentMouseDown = vi.fn()
    const parentKeyDown = vi.fn()
    quoteCard.addEventListener('click', parentClick)
    quoteCard.addEventListener('click', parentClickCapture, true)
    quoteCard.addEventListener('pointerdown', parentPointerDown)
    quoteCard.addEventListener('mousedown', parentMouseDown)
    quoteCard.addEventListener('keydown', parentKeyDown)

    const onToggleExpand = vi.fn()
    applyAiAction(
      quoteCard,
      {
        topicId: 'engagement_bait',
        topicName: 'Engagement Bait',
        score: 0.78,
        displayMode: 'collapsed',
      },
      {
        username: 'turingou',
        tweetText: 'Quoted bait',
        onToggleExpand,
        onNotTopic: () => {},
      },
    )

    const banner = quoteCard.querySelector<HTMLElement>(`:scope > [${AI_BANNER_ATTR}]`)!
    banner.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    banner.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
    banner.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    banner.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    // Blank-area banner click must be blocked even before capture listeners on ancestor div[role="link"]
    expect(parentClickCapture).not.toHaveBeenCalled()

    const wrongBtn = banner.querySelectorAll('button')[0]!
    const showBtn = banner.querySelectorAll('button')[1]!
    expect(wrongBtn.getAttribute('aria-description')).toContain('Not Engagement Bait')
    expect(showBtn.getAttribute('aria-expanded')).toBe('false')
    showBtn.click()

    expect(parentClick).not.toHaveBeenCalled()
    expect(parentPointerDown).not.toHaveBeenCalled()
    expect(parentMouseDown).not.toHaveBeenCalled()
    expect(parentKeyDown).not.toHaveBeenCalled()
    expect(onToggleExpand).toHaveBeenCalledWith(true)
    expect(quoteCard.getAttribute(AI_MODE_ATTR)).toBe('expanded')
    expect(showBtn.getAttribute('aria-expanded')).toBe('true')
  })

  it('scopes cellInnerDiv and li[data-index] hidden rules to top-level tweet root so hiding a quote card does not hide outer tweet', () => {
    expect(AI_DOM_STYLES).toContain(
      `[data-testid="cellInnerDiv"]:has([${TWEET_ROOT_ATTR}]:is([${AI_MODE_ATTR}="hidden"], [${ACTION_ATTR}="hide"]))`,
    )
    expect(AI_DOM_STYLES).toContain(
      `li[data-index]:has([${TWEET_ROOT_ATTR}]:is([${AI_MODE_ATTR}="hidden"], [${ACTION_ATTR}="hide"])):not(:has([${TWEET_ROOT_ATTR}]:not([${AI_MODE_ATTR}="hidden"]):not([${ACTION_ATTR}="hide"]))) {`,
    )
    expect(AI_DOM_STYLES).toContain('height: 1px !important;')
    expect(AI_DOM_STYLES).toContain(`[${QUOTE_CARD_ATTR}]:is([${AI_MODE_ATTR}="hidden"], [${ACTION_ATTR}="hide"])`)
    expect(AI_DOM_STYLES).not.toContain(`[data-testid="cellInnerDiv"]:has([${AI_MODE_ATTR}="hidden"])`)
  })

  it('frames the outer padded wrapper for New X block-pending & preview while keeping Classic X and quote cards scoped to their own box', () => {
    const style = document.createElement('style')
    style.textContent = AI_DOM_STYLES
    document.body.appendChild(style)

    // 1. New X Relay top-level tweet inside padded wrapper (px-horizontal py-vertical)
    const newXWrapper = document.createElement('div')
    newXWrapper.setAttribute('role', 'link')
    newXWrapper.style.padding = '12px 16px'
    newXWrapper.innerHTML = `
      <a aria-hidden="true" href="/alice/status/1"></a>
      <article id="new-x-art" ${TWEET_ROOT_ATTR}="">
        <div>Tweet content</div>
        <div role="link" data-slot="embedded-tweet-frame" id="new-x-quote" ${QUOTE_CARD_ATTR}="1">
          <article>Quoted content</article>
        </div>
      </article>
    `
    document.body.appendChild(newXWrapper)
    const newXArt = newXWrapper.querySelector('#new-x-art')!
    const newXQuote = newXWrapper.querySelector('#new-x-quote')!

    newXArt.setAttribute(ACTION_ATTR, 'block-pending')
    expect(getComputedStyle(newXWrapper).outlineStyle).toBe('solid')
    expect(getComputedStyle(newXWrapper).outlineWidth).toBe('2px')
    expect(getComputedStyle(newXWrapper).opacity).toBe('0.5')
    expect(getComputedStyle(newXArt).outlineStyle).toBe('none')
    expect(getComputedStyle(newXArt).opacity).toBe('1')

    newXArt.removeAttribute(ACTION_ATTR)
    newXArt.setAttribute(PREVIEW_ATTR, '1')
    expect(getComputedStyle(newXWrapper).outlineStyle).toBe('dashed')
    expect(getComputedStyle(newXArt).outlineStyle).toBe('none')
    newXArt.removeAttribute(PREVIEW_ATTR)

    // Quote card block-pending must style only the quote card, not the outer tweet wrapper
    newXQuote.setAttribute(ACTION_ATTR, 'block-pending')
    expect(getComputedStyle(newXQuote).outlineStyle).toBe('solid')
    expect(getComputedStyle(newXQuote).opacity).toBe('0.5')
    expect(getComputedStyle(newXWrapper).outlineStyle).toBe('none')
    expect(getComputedStyle(newXWrapper).opacity).toBe('1')

    // 2. Classic X top-level tweet must still style <article data-testid="tweet"> directly
    const classicCell = document.createElement('div')
    classicCell.setAttribute('data-testid', 'cellInnerDiv')
    classicCell.innerHTML = `<article data-testid="tweet" id="classic-art" ${TWEET_ROOT_ATTR}=""><div>Classic</div></article>`
    document.body.appendChild(classicCell)
    const classicArt = classicCell.querySelector('#classic-art')!
    classicArt.setAttribute(ACTION_ATTR, 'block-pending')
    expect(getComputedStyle(classicArt).outlineStyle).toBe('solid')
    expect(getComputedStyle(classicArt).opacity).toBe('0.5')
    expect(getComputedStyle(classicCell).outlineStyle).toBe('none')
  })

  it('removes outer New X wrapper padding/hover/siblings on collapse, trims top padding on expand, and guards wrapper clicks', () => {
    const style = document.createElement('style')
    style.textContent = AI_DOM_STYLES
    document.body.appendChild(style)

    const wrapper = document.createElement('div')
    wrapper.setAttribute('role', 'link')
    wrapper.setAttribute('data-href', '/alice/status/123')
    wrapper.style.padding = '12px 16px'
    wrapper.style.cursor = 'pointer'
    wrapper.style.width = '390px'
    wrapper.style.boxSizing = 'border-box'
    wrapper.innerHTML = `
      <a aria-hidden="true" id="overlay-link" href="/alice/status/123"></a>
      <article id="new-x-collapse" ${TWEET_ROOT_ATTR}="">
        <div style="height:120px">Original tweet body</div>
      </article>
      <div id="facepile-sibling" style="height:28px">Facepile</div>
    `
    document.body.appendChild(wrapper)

    const article = wrapper.querySelector('#new-x-collapse')!
    const overlayLink = wrapper.querySelector('#overlay-link')!
    const facepile = wrapper.querySelector('#facepile-sibling')!

    applyAiAction(
      article,
      {
        topicId: 'engagement_bait',
        topicName: 'Engagement Bait',
        score: 0.94,
        displayMode: 'collapsed',
      },
      {
        username: 'alice',
        tweetText: 'Original tweet body',
        onNotTopic: () => {},
      },
    )

    const collapsedStyle = getComputedStyle(wrapper)
    expect(collapsedStyle.paddingTop).toBe('0px')
    expect(collapsedStyle.paddingBottom).toBe('0px')
    expect(collapsedStyle.paddingLeft).toBe('0px')
    expect(collapsedStyle.paddingRight).toBe('0px')
    expect(collapsedStyle.cursor).toBe('default')
    expect(getComputedStyle(overlayLink).display).toBe('none')
    expect(getComputedStyle(facepile).display).toBe('none')

    const banner = article.querySelector<HTMLElement>(`:scope > [${AI_BANNER_ATTR}]`)!
    expect(Math.round(wrapper.getBoundingClientRect().height)).toBe(Math.round(banner.getBoundingClientRect().height))
    expect(wrapper.getBoundingClientRect().height).toBeLessThan(46)

    // Non-button click on wrapper itself must be blocked in capture phase while collapsed
    const wrapperCapture = vi.fn()
    wrapper.addEventListener('click', wrapperCapture, true)
    wrapper.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(wrapperCapture).not.toHaveBeenCalled()

    // Expand via Show button: top outer padding stays 0, bottom/inline padding restored for tweet body
    const showBtn = banner.querySelectorAll('button')[1]!
    showBtn.click()
    const expandedStyle = getComputedStyle(wrapper)
    expect(article.getAttribute(AI_MODE_ATTR)).toBe('expanded')
    expect(expandedStyle.paddingTop).toBe('0px')
    expect(expandedStyle.paddingBottom).toBe('12px')
    expect(expandedStyle.paddingLeft).toBe('16px')
    expect(expandedStyle.paddingRight).toBe('16px')
    expect(getComputedStyle(facepile).display).not.toBe('none')
  })

  it('collapses single-tweet li[data-index] to 1px on hide without hiding visible siblings in a multi-tweet conversation module', () => {
    const style = document.createElement('style')
    style.textContent = AI_DOM_STYLES
    document.body.appendChild(style)

    const ul = document.createElement('ul')
    ul.innerHTML = `
      <li data-index="0" id="single-li">
        <div id="single-wrap" style="padding:12px 16px">
          <article id="single-art" ${TWEET_ROOT_ATTR}=""><div style="height:80px">Single</div></article>
        </div>
      </li>
      <li data-index="1" id="thread-li">
        <div style="display:flex;flex-direction:column">
          <div id="thread-wrap-1" style="padding:12px 16px">
            <article id="thread-art-1" ${TWEET_ROOT_ATTR}=""><div style="height:80px">Visible parent</div></article>
          </div>
          <div id="thread-wrap-2" style="padding:12px 16px">
            <article id="thread-art-2" ${TWEET_ROOT_ATTR}=""><div style="height:80px">Hidden reply</div></article>
          </div>
        </div>
      </li>
    `
    document.body.appendChild(ul)

    const singleLi = ul.querySelector('#single-li')!
    const singleArt = ul.querySelector('#single-art')!
    const threadLi = ul.querySelector('#thread-li')!
    const threadWrap1 = ul.querySelector('#thread-wrap-1')!
    const threadWrap2 = ul.querySelector('#thread-wrap-2')!
    const threadArt1 = ul.querySelector('#thread-art-1')!
    const threadArt2 = ul.querySelector('#thread-art-2')!

    // Hide single-tweet row -> li[data-index] collapses to 1px
    singleArt.setAttribute(ACTION_ATTR, 'hide')
    expect(getComputedStyle(singleLi).height).toBe('1px')

    // Hide only the reply inside a 2-tweet conversation module -> parent tweet & li stay visible
    threadArt2.setAttribute(AI_MODE_ATTR, 'hidden')
    expect(getComputedStyle(threadWrap2).display).toBe('none')
    expect(getComputedStyle(threadWrap1).display).not.toBe('none')
    expect(threadLi.getBoundingClientRect().height).toBeGreaterThan(50)

    // Hide the remaining tweet too -> now the whole li[data-index] collapses to 1px
    threadArt1.setAttribute(ACTION_ATTR, 'hide')
    expect(getComputedStyle(threadLi).height).toBe('1px')
  })
})

describe('findQuoteCardElements', () => {
  it('finds L1 and nested L2 quote cards on classic X DOM while ignoring link/media cards', () => {
    const article = document.createElement('article')
    article.setAttribute('data-testid', 'tweet')
    article.innerHTML = `
      <div data-testid="User-Name">@yan5xu</div>
      <div data-testid="tweetText">outer comment</div>
      <div role="link" tabindex="0" data-testid="card.wrapper"><span>Regular URL preview</span></div>
      <div role="link" tabindex="0" id="l1-card">
        <div data-testid="User-Name">@turingou</div>
        <div data-testid="tweetText">L1 quote</div>
        <div role="link" tabindex="0" data-testid="nestedQuotePreview" id="l2-card">
          <div class="bar"></div>
          <div>
            <div data-testid="User-Name">@imjustnewatai</div>
            <div data-testid="tweetText">L2 nested quote</div>
          </div>
        </div>
      </div>
    `
    const cards = findQuoteCardElements(article)
    expect(cards).toHaveLength(2)
    expect(cards[0]!.id).toBe('l1-card')
    expect(cards[1]!.id).toBe('l2-card')
  })

  it('finds L1 and nested L2 quote cards on new X Relay DOM (nested <article> without data-testid)', () => {
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-href', '/yan5xu/status/2125564959371514288')
    wrapper.innerHTML = `
      <article class="flex flex-col gap-1" id="l0-art">
        <a href="/yan5xu">@yan5xu</a>
        <div role="link" data-navigation-stop="" id="new-l1-card">
          <article id="nested-l1-art">
            <a href="/turingou">@turingou</a>
            <a href="/turingou/status/2125446434392854718">Nov 25</a>
            <div role="link" data-navigation-stop="" id="new-l2-card">
              <a href="/imjustnewatai/status/2125374669024833745">Nov 25</a>
            </div>
          </article>
        </div>
      </article>
    `
    const l0 = wrapper.querySelector('#l0-art')!
    const nestedArt = wrapper.querySelector('#nested-l1-art')!
    const cards = findQuoteCardElements(l0)
    expect(cards).toHaveLength(2)
    expect(cards[0]!.id).toBe('new-l1-card')
    expect(cards[1]!.id).toBe('new-l2-card')

    // extractTweetFromDOM ignores nested <article> and resolves L0 from parent data-href
    const cache = new TweetDataCache()
    cache.addAll([
      {
        tweetId: '2125564959371514288',
        text: 'outer',
        username: 'yan5xu',
        displayName: 'yan5xu',
        avatarUrl: null,
        isBlueVerified: true,
        isVerified: false,
        isReply: false,
        hasLinks: false,
        hasMedia: false,
      },
    ])
    expect(extractTweetFromDOM(nestedArt, cache)).toBeNull()
    expect(extractTweetFromDOM(l0, cache)?.tweetId).toBe('2125564959371514288')
    expect(decodeRelayTweetId(btoa('Tweet:2125564959371514288'))).toBe('2125564959371514288')
  })

  it('unwraps New X repost <article> so reposted tweets are not mistaken for L1 quote cards', () => {
    const wrapper = document.createElement('div')
    wrapper.setAttribute('role', 'link')
    wrapper.setAttribute('data-href', '/YangYang16889/status/2125865509996335204')
    wrapper.innerHTML = `
      <article class="flex flex-col gap-1" id="repost-outer">
        <div><a href="/shadcn">shadcn reposted</a></div>
        <article class="flex flex-col gap-1" id="repost-inner">
          <a href="/YangYang16889/status/2125865509996335204">2h</a>
          <div role="link" data-slot="embedded-tweet-frame" id="repost-l1-quote" data-href="/shadcn/status/2125840476817269029">
            <article id="repost-l1-art">
              <a href="/shadcn/status/2125840476817269029">3h</a>
              <div role="link" data-navigation-stop="" id="repost-l2-quote">
                <a href="/third/status/2125800000000000000">4h</a>
              </div>
            </article>
          </div>
        </article>
      </article>
    `
    const repostOuter = wrapper.querySelector('#repost-outer')!
    const cards = findQuoteCardElements(repostOuter)
    expect(cards).toHaveLength(2)
    expect(cards[0]!.id).toBe('repost-l1-quote')
    expect(cards[1]!.id).toBe('repost-l2-quote')

    // Repost with NO quote card must return [] (never the inner reposted <article>)
    wrapper.querySelector('#repost-l1-quote')!.remove()
    expect(findQuoteCardElements(repostOuter)).toEqual([])

    // Also resolves tweetId from inner repost status link when data-href is absent
    wrapper.removeAttribute('data-href')
    const cache = new TweetDataCache()
    cache.addAll([
      {
        tweetId: '2125865509996335204',
        text: 'reposted body',
        username: 'YangYang16889',
        displayName: 'YangYang',
        avatarUrl: null,
        isBlueVerified: false,
        isVerified: false,
        isReply: false,
        hasLinks: false,
        hasMedia: false,
      },
    ])
    expect(extractTweetFromDOM(repostOuter, cache)?.tweetId).toBe('2125865509996335204')
  })

  it('returns only L1 when there is no nested quote or L2 is unavailable', () => {
    const article = document.createElement('article')
    article.setAttribute('data-testid', 'tweet')
    article.innerHTML = `
      <div role="link" tabindex="0" id="l1-card">
        <div data-testid="Tweet-User-Avatar"><img src="a.jpg" /></div>
        <div data-testid="tweetText">L1 quote</div>
        <div role="link" tabindex="0" data-testid="nestedQuotePreview"><span>This Post is unavailable.</span></div>
      </div>
    `
    const cards = findQuoteCardElements(article)
    expect(cards).toHaveLength(1)
    expect(cards[0]!.id).toBe('l1-card')
  })

  it('returns empty array when there are no quote cards', () => {
    const article = document.createElement('article')
    article.setAttribute('data-testid', 'tweet')
    article.innerHTML = `
      <div data-testid="User-Name">@author</div>
      <div role="link" tabindex="0"><span>Media or link card</span></div>
    `
    expect(findQuoteCardElements(article)).toEqual([])
  })
})

describe('New X SSR pre-hydration collapse, cache merging, and bridge handshake', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('collapses via attributes + CSS pseudo-elements when deferBannerDom is true and upgrades cleanly once hydrated', () => {
    const style = document.createElement('style')
    style.textContent = AI_DOM_STYLES
    document.body.appendChild(style)

    const wrapper = document.createElement('div')
    wrapper.setAttribute('role', 'link')
    wrapper.setAttribute('data-href', '/Smateur/status/2138810175037562996')
    wrapper.style.padding = '12px 16px'
    wrapper.style.width = '420px'
    wrapper.innerHTML = `
      <article class="flex flex-col gap-1" id="ssr-reply" ${TWEET_ROOT_ATTR}="">
        <div id="ssr-child-1">Header</div>
        <div id="ssr-child-2" style="height:100px">SSR reply body</div>
      </article>
    `
    document.body.appendChild(wrapper)

    const article = wrapper.querySelector<HTMLElement>('#ssr-reply')!
    const child1 = wrapper.querySelector<HTMLElement>('#ssr-child-1')!
    const child2 = wrapper.querySelector<HTMLElement>('#ssr-child-2')!
    const onToggleExpand = vi.fn()

    // 1. Pre-hydration collapse: zero child elements added to <article>, SSR body hidden immediately
    applyCollapsedBanner(article, {
      key: 'rule:blue-replies',
      badgeText: 'Blue Verified Replies',
      username: 'Smateur',
      deferBannerDom: true,
      onToggleExpand,
    })

    expect(article.children).toHaveLength(2)
    expect(article.querySelector(`[${AI_BANNER_ATTR}]`)).toBeNull()
    expect(article.getAttribute(AI_MODE_ATTR)).toBe('collapsed')
    expect(article.getAttribute(PREHYDRATE_LABEL_ATTR)).toBe('Collapsed · Blue Verified Replies · from @Smateur')
    expect(article.getAttribute(PREHYDRATE_ACTION_ATTR)).toBe('Show')
    expect(getComputedStyle(child1).display).toBe('none')
    expect(getComputedStyle(child2).display).toBe('none')
    const prehydrateHeight = Math.round(wrapper.getBoundingClientRect().height)
    expect(prehydrateHeight).toBeGreaterThan(28)
    expect(prehydrateHeight).toBeLessThan(46)

    // 2. Post-hydration upgrade (deferBannerDom: false): swaps pseudo-banner to real DOM banner with zero height shift
    applyCollapsedBanner(article, {
      key: 'rule:blue-replies',
      badgeText: 'Blue Verified Replies',
      username: 'Smateur',
      deferBannerDom: false,
      onToggleExpand,
    })

    expect(article.hasAttribute(PREHYDRATE_LABEL_ATTR)).toBe(false)
    expect(article.hasAttribute(PREHYDRATE_ACTION_ATTR)).toBe(false)
    const banner = article.querySelector<HTMLElement>(`:scope > [${AI_BANNER_ATTR}]`)
    expect(banner).not.toBeNull()
    expect(Math.round(wrapper.getBoundingClientRect().height)).toBe(prehydrateHeight)

    // 3. Also verify clicking the right-hand Show zone while still pre-hydrated expands & blocks parent link capture
    applyCollapsedBanner(article, {
      key: 'rule:blue-replies',
      badgeText: 'Blue Verified Replies',
      username: 'Smateur',
      deferBannerDom: true,
      onToggleExpand,
    })
    const parentCapture = vi.fn()
    wrapper.addEventListener('click', parentCapture, true)
    const rect = article.getBoundingClientRect()
    article.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        clientX: rect.right - 16,
        clientY: rect.top + rect.height / 2,
      }),
    )
    expect(parentCapture).not.toHaveBeenCalled()
    expect(onToggleExpand).toHaveBeenCalledWith(true)
    expect(article.getAttribute(AI_MODE_ATTR)).toBeNull()
  })

  it('preserves rich tweet & user fields in TweetDataCache when a sparse secondary fragment arrives', () => {
    const cache = new TweetDataCache()
    cache.addAll([
      {
        tweetId: '2138637288787861806',
        text: 'Full focal tweet text from threaded_conversation_with_injections_v2',
        userId: '121908437',
        username: 'tualatrix',
        displayName: '图拉鼎',
        avatarUrl: 'https://pbs.twimg.com/a.jpg',
        isBlueVerified: true,
        isVerified: false,
        followerCount: 115056,
        followingCount: 1486,
        statusesCount: 32000,
        accountCreatedAt: '2010-03-11T00:00:00.000Z',
        isFollowing: true,
        isReply: true,
        hasLinks: true,
        hasMedia: false,
        quotedTweet: {
          tweetId: '999',
          text: 'Quoted post',
          username: 'quoted_user',
          displayName: 'Quoted',
          avatarUrl: null,
          isBlueVerified: false,
          isVerified: false,
          isReply: false,
          hasLinks: false,
          hasMedia: false,
        },
      },
      // Trailing sparse `data.tweet_result_by_rest_id` fragment in TweetDetail
      {
        tweetId: '2138637288787861806',
        text: 'Full focal tweet text from threaded_conversation_with_injections_v2',
        userId: '121908437',
        username: 'tualatrix',
        displayName: '图拉鼎',
        avatarUrl: 'https://pbs.twimg.com/a.jpg',
        isBlueVerified: true,
        isVerified: false,
        isFollowing: false,
        isReply: false,
        hasLinks: false,
        hasMedia: false,
      },
    ])

    const merged = cache.getByTweetId('2138637288787861806')!
    expect(merged.isFollowing).toBe(true)
    expect(merged.isReply).toBe(true)
    expect(merged.followerCount).toBe(115056)
    expect(merged.followingCount).toBe(1486)
    expect(merged.statusesCount).toBe(32000)
    expect(merged.quotedTweet?.tweetId).toBe('999')
  })

  it('resolves pre-hydration New X SSR focal <article> via /analytics link or pathname + author link', () => {
    const prevUrl = location.pathname + location.search + location.hash
    history.replaceState(null, '', '/tualatrix/status/2138637288787861806')
    try {
      const cache = new TweetDataCache()
      cache.addAll([
        {
          tweetId: '2138637288787861806',
          text: 'Focal post',
          username: 'tualatrix',
          displayName: '图拉鼎',
          avatarUrl: null,
          isBlueVerified: true,
          isVerified: false,
          isReply: false,
          hasLinks: false,
          hasMedia: false,
        },
      ])

      // Case A: SSR focal article with /analytics link but no localized timestamp link yet
      const focalWithAnalytics = document.createElement('article')
      focalWithAnalytics.innerHTML = `
        <a href="/tualatrix">@tualatrix</a>
        <a href="/tualatrix/status/2138637288787861806/analytics">14K Views</a>
      `
      document.body.appendChild(focalWithAnalytics)
      expect(extractTweetFromDOM(focalWithAnalytics, cache)?.tweetId).toBe('2138637288787861806')

      // Case B: Early streamed SSR focal article with only author links (no /status/ link yet)
      const focalEarlyStream = document.createElement('article')
      focalEarlyStream.innerHTML = `<a href="/tualatrix">@tualatrix</a><div>Streaming focal body</div>`
      document.body.appendChild(focalEarlyStream)
      expect(extractTweetFromDOM(focalEarlyStream, cache)?.tweetId).toBe('2138637288787861806')
    } finally {
      history.replaceState(null, '', prevUrl)
    }
  })

  it('does not leak a 50ms setInterval in waitForBridge when bridge responds synchronously to initial ping', async () => {
    let pingCount = 0
    const onPing = () => {
      pingCount++
      window.dispatchEvent(new CustomEvent(BRIDGE_READY_EVENT))
    }
    window.addEventListener(BRIDGE_PING_EVENT, onPing)
    try {
      await waitForBridge(1000)
      expect(pingCount).toBe(1)

      // Wait >3 interval ticks (180ms) and verify no leaked interval keeps firing BRIDGE_PING_EVENT
      await new Promise((resolve) => setTimeout(resolve, 180))
      expect(pingCount).toBe(1)
    } finally {
      window.removeEventListener(BRIDGE_PING_EVENT, onPing)
    }
  })
})
