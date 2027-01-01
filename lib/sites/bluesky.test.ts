import { describe, it, expect, beforeEach, vi } from 'vitest'
import { extractBlueskyItem, blueskyAdapter } from './bluesky'
import { BlueskyPostCache, parseBlueskyFeedResponse } from './bluesky-api'
import { compileRules, matchCompiledRulesForItem } from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'

describe('Bluesky adapter', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  function mountFeedItem() {
    document.body.innerHTML = `
      <div id="feed">
        <div data-testid="feedItem-by-bsky.app">
          <a href="/profile/bsky.app/post/3l6oveex3ii2l">2h</a>
          <div data-testid="postText">Bluesky v1.138 is live with view counts and crypto news!</div>
          <button data-testid="likeCount">63K</button>
        </div>
      </div>
    `
    return document.querySelector('[data-testid="feedItem-by-bsky.app"]')!
  }

  it('extracts feed item handle, rkey id, text, url, and compact like count', () => {
    const el = mountFeedItem()
    const item = extractBlueskyItem(el)
    expect(item).toMatchObject({
      platform: 'bluesky',
      id: 'bsky.app/3l6oveex3ii2l',
      kind: 'post',
      text: 'Bluesky v1.138 is live with view counts and crypto news!',
      url: 'https://bsky.app/profile/bsky.app/post/3l6oveex3ii2l',
      author: { handle: 'bsky.app' },
      score: 63000,
    })
  })

  it('extracts thread reply items as kind="comment"', () => {
    document.body.innerHTML = `
      <div data-testid="postThreadItem-by-alice.bsky.social">
        <a href="/profile/alice.bsky.social/post/3abc999">5m</a>
        <div data-testid="postText">Great update!</div>
        <button data-testid="likeCount">12</button>
      </div>
    `
    const el = document.querySelector('[data-testid="postThreadItem-by-alice.bsky.social"]')!
    expect(extractBlueskyItem(el)).toMatchObject({
      platform: 'bluesky',
      id: 'alice.bsky.social/3abc999',
      kind: 'comment',
      author: { handle: 'alice.bsky.social' },
      score: 12,
    })
  })

  it('collapses feed item with banner and restores on Show', () => {
    const el = mountFeedItem()
    const item = extractBlueskyItem(el)!
    const onExpand = vi.fn(() => blueskyAdapter.clearAction(item))

    blueskyAdapter.applyAction(item, { kind: 'rule', ruleName: 'No Crypto', action: 'mark' }, { onExpand })

    expect(el.getAttribute('data-tf-hidden')).toBe('1')
    const banner = el.previousElementSibling!
    expect(banner.getAttribute('data-tf-bsky-banner-for')).toBe('bsky.app/3l6oveex3ii2l')

    banner.querySelector('button')!.click()
    expect(onExpand).toHaveBeenCalledTimes(1)
    expect(el.getAttribute('data-tf-hidden')).toBeNull()
    expect(document.querySelector('[data-tf-bsky-banner-for="bsky.app/3l6oveex3ii2l"]')).toBeNull()
  })

  it('matches Bluesky-scoped expression rules', () => {
    const el = mountFeedItem()
    const item = extractBlueskyItem(el)!
    const rules: FilterRule[] = [
      {
        id: 'r-bsky',
        platform: 'bluesky',
        name: 'Filter crypto',
        enabled: true,
        condition: "post.text contains 'crypto' && author.handle == 'bsky.app'",
        action: 'mark',
        defaultAction: 'mark',
        stats: { matched: 0 },
      },
    ]
    const matched = matchCompiledRulesForItem(compileRules(rules), item)
    expect(matched?.id).toBe('r-bsky')
  })

  it('parses /xrpc/app.bsky.feed.* responses and enriches DOM extraction (langs + following whitelist)', () => {
    const apiJson = {
      feed: [
        {
          post: {
            uri: 'at://did:plc:abc/app.bsky.feed.post/3l6oveex3ii2l',
            author: {
              did: 'did:plc:abc',
              handle: 'bsky.app',
              displayName: 'Bluesky',
              viewer: { following: 'at://did:plc:me/app.bsky.graph.follow/123' },
            },
            record: {
              text: 'Full untruncated AT Protocol post text',
              langs: ['en'],
            },
            likeCount: 63421,
          },
        },
      ],
    }

    const parsed = parseBlueskyFeedResponse(apiJson)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({
      id: 'bsky.app/3l6oveex3ii2l',
      lang: 'en',
      likeCount: 63421,
      isFollowing: true,
    })

    const cache = new BlueskyPostCache()
    cache.addMany(parsed)
    const el = mountFeedItem()
    const enriched = extractBlueskyItem(el, cache)
    expect(enriched).toMatchObject({
      text: 'Full untruncated AT Protocol post text',
      lang: 'en',
      score: 63421,
      author: { handle: 'bsky.app', name: 'Bluesky' },
      skipFilter: true,
    })
  })
})
