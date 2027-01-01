import { describe, it, expect, beforeEach, vi } from 'vitest'
import { extractYouTubeComment, getYouTubeVideoTitle, youtubeAdapter } from './youtube'
import { parseYouTubeCommentsResponse, YouTubeCommentCache } from './youtube-api'
import { getFeedItemAiText } from './types'
import { compileRules, matchCompiledRulesForItem } from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'

describe('YouTube Comments adapter', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  function mountThread() {
    document.body.innerHTML = `
      <ytd-comment-thread-renderer>
        <ytd-comment-view-model id="comment-1">
          <div id="body">
            <a id="author-text" href="/@CryptoScammer">@CryptoScammer</a>
            <span id="published-time-text">
              <a href="/watch?v=aircAruvnKk&lc=UgwTjSjSb3QH_WW4EiB4AaABAg">2 hours ago</a>
            </span>
            <yt-attributed-string id="content-text">Message me on Telegram for 10x crypto returns!</yt-attributed-string>
            <span id="vote-count-middle">1.8K</span>
          </div>
        </ytd-comment-view-model>
        <ytd-comment-replies-renderer id="replies-1">Replies stay untouched</ytd-comment-replies-renderer>
      </ytd-comment-thread-renderer>
    `
    return document.querySelector('ytd-comment-view-model')!
  }

  it('extracts comment id, handle without @, text, url, and compact like count', () => {
    const el = mountThread()
    const item = extractYouTubeComment(el)
    expect(item).toMatchObject({
      platform: 'youtube',
      id: 'UgwTjSjSb3QH_WW4EiB4AaABAg',
      kind: 'comment',
      text: 'Message me on Telegram for 10x crypto returns!',
      url: 'https://www.youtube.com/watch?v=aircAruvnKk&lc=UgwTjSjSb3QH_WW4EiB4AaABAg',
      author: { handle: 'CryptoScammer' },
      score: 1800,
    })
  })

  it('collapses comment with banner while keeping replies renderer untouched, and restores on Show', () => {
    const el = mountThread()
    const replies = document.getElementById('replies-1')!
    const item = extractYouTubeComment(el)!
    const onExpand = vi.fn(() => youtubeAdapter.clearAction(item))

    youtubeAdapter.applyAction(item, { kind: 'rule', ruleName: 'No Telegram Scam', action: 'mark' }, { onExpand })

    expect(el.getAttribute('data-tf-hidden')).toBe('1')
    expect(replies.getAttribute('data-tf-hidden')).toBeNull()
    const banner = el.previousElementSibling!
    expect(banner.getAttribute('data-tf-yt-banner-for')).toBe('UgwTjSjSb3QH_WW4EiB4AaABAg')

    banner.querySelector('button')!.click()
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(el.getAttribute('data-tf-hidden')).toBeNull()
    expect(document.querySelector('[data-tf-yt-banner-for="UgwTjSjSb3QH_WW4EiB4AaABAg"]')).toBeNull()
  })

  it('observes dynamically lazy-loaded comments via MutationObserver', async () => {
    const seen: string[] = []
    const stop = youtubeAdapter.observe((items) => {
      for (const item of items) seen.push(item.id)
    })

    const thread = document.createElement('ytd-comment-thread-renderer')
    thread.innerHTML = `
      <ytd-comment-view-model>
        <a id="author-text">@viewer</a>
        <span id="published-time-text"><a href="/watch?v=abc&lc=UgxDynamic123">1m ago</a></span>
        <span id="content-text">Lazy loaded comment text</span>
        <span id="vote-count-middle">42</span>
      </ytd-comment-view-model>
    `
    document.body.appendChild(thread)

    await new Promise((r) => setTimeout(r, 140))
    stop()
    expect(seen).toContain('UgxDynamic123')
  })

  it('matches YouTube-scoped expression rules', () => {
    const el = mountThread()
    const item = extractYouTubeComment(el)!
    const rules: FilterRule[] = [
      {
        id: 'r-yt',
        platform: 'youtube',
        name: 'Telegram scam',
        enabled: true,
        condition: "post.text contains 'telegram' && post.score > 100",
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
    ]
    const matched = matchCompiledRulesForItem(compileRules(rules), item)
    expect(matched?.id).toBe('r-yt')
  })

  it('parses /youtubei/v1/next commentEntityPayload and enriches DOM extraction (full text + creator whitelist)', () => {
    const payload = {
      frameworkUpdates: {
        entityBatchUpdate: {
          mutations: [
            {
              payload: {
                commentEntityPayload: {
                  properties: {
                    commentId: 'UgwTjSjSb3QH_WW4EiB4AaABAg',
                    content: { content: 'Full untruncated comment text from InnerTube API' },
                    replyLevel: 0,
                  },
                  author: {
                    channelId: 'UCsoBycBS1BrNPVKpC9DCiEg',
                    displayName: '@CreatorChannel',
                    isVerified: true,
                    isCurrentUser: false,
                    isCreator: true,
                    isArtist: false,
                  },
                  toolbar: {
                    likeCountNotliked: '2.4K',
                  },
                },
              },
            },
          ],
        },
      },
    }
    const parsed = parseYouTubeCommentsResponse(payload)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({
      commentId: 'UgwTjSjSb3QH_WW4EiB4AaABAg',
      authorHandle: 'CreatorChannel',
      isVerified: true,
      isCreator: true,
      likeCount: 2400,
    })

    const cache = new YouTubeCommentCache()
    cache.addMany(parsed)
    const el = mountThread()
    const enriched = extractYouTubeComment(el, cache)
    expect(enriched).toMatchObject({
      text: 'Full untruncated comment text from InnerTube API',
      author: { handle: 'CreatorChannel', verified: true },
      score: 2400,
      skipFilter: true,
    })
  })

  it('extracts YouTube video title from watch heading or document.title for AI comment context', () => {
    document.title = '(3) Avengers: Doomsday Official Trailer - YouTube'
    const el = mountThread()
    const fromDocTitle = extractYouTubeComment(el)!
    expect(fromDocTitle.contextTitle).toBe('Avengers: Doomsday Official Trailer')
    expect(getFeedItemAiText(fromDocTitle)).toBe(
      '[Video: Avengers: Doomsday Official Trailer]\nMessage me on Telegram for 10x crypto returns!',
    )

    // Watch metadata heading takes priority over document.title
    const heading = document.createElement('ytd-watch-metadata')
    heading.innerHTML = '<h1><yt-formatted-string>GTA 6 Ending Explained</yt-formatted-string></h1>'
    document.body.appendChild(heading)
    expect(getYouTubeVideoTitle(document)).toBe('GTA 6 Ending Explained')

    // Bare "YouTube" title is ignored
    heading.remove()
    document.title = 'YouTube'
    expect(getYouTubeVideoTitle(document)).toBeUndefined()
    document.title = ''
  })
})
