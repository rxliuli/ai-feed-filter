import { describe, it, expect } from 'vitest'
import { parseGraphqlStreamPayload, parseTimelineResponse, type ApiTweetData } from './api-parser'
import { evaluateCondition, matchRules } from '@/lib/rules/engine'
import type { FilterRule } from '@/lib/rules/types'
import type { TweetData } from './types'

const cryptoNftCondition = [
  "user.description contains 'crypto'",
  "user.description contains 'blockchain'",
  "user.description contains 'web3'",
  "user.description contains 'defi'",
  "user.description contains 'nft'",
  "user.screen_name contains 'crypto'",
  "user.screen_name contains 'nft'",
  "user.name contains 'crypto'",
  "user.name contains 'nft'",
  "tweet.text contains 'crypto'",
  "(tweet.text contains 'airdrop' && tweet.text contains 'claim')",
  "(tweet.text contains 'free' && tweet.text contains 'mint' && tweet.text contains 'nft')",
].join(' || ')

const suspiciousCondition = [
  "is_null(user.avatar) || user.avatar contains 'default_profile'",
  'user.followers / user.following < 0.01',
  "(user.screen_name matches '^[a-zA-Z]+\\d{8,}$' && (user.followers < 100 || days_since(user.created_at) < 90))",
  'days_since(user.created_at) < 7',
  'user.followers < 10',
].join(' || ')

const testFilterRules: FilterRule[] = [
  {
    id: 'test-crypto-nft',
    platform: 'x',
    name: 'Crypto / NFT / Web3',
    condition: cryptoNftCondition,
    enabled: true,
    action: 'mark',
    defaultAction: 'mark',
    stats: { matched: 0 },
  },
  {
    id: 'test-suspicious',
    platform: 'x',
    name: 'Suspicious Account',
    condition: suspiciousCondition,
    enabled: true,
    action: 'mark',
    defaultAction: 'mark',
    stats: { matched: 0 },
  },
]
import searchData from './assets/SearchTimeline-crypto.json'
import homeData from './assets/HomeTimeline.json'
import userTweetsData from './assets/UserTweetsAndReplies.json'

/** Convert ApiTweetData to TweetData for rule evaluation */
function toTweetData(
  overrides: Partial<ApiTweetData> & Pick<ApiTweetData, 'tweetId' | 'text' | 'username' | 'displayName' | 'avatarUrl'>,
): TweetData {
  return {
    element: null as any,
    isBlueVerified: false,
    isVerified: false,
    isReply: false,
    hasLinks: false,
    hasMedia: false,
    ...overrides,
  }
}

describe('parseTimelineResponse', () => {
  const results = parseTimelineResponse(searchData)

  it('extracts tweets from SearchTimeline response', () => {
    expect(results.length).toBeGreaterThan(0)
  })

  it('extracts basic tweet fields', () => {
    const tweet = results[0]!
    expect(tweet.tweetId).toBeTruthy()
    expect(tweet.text).toBeTruthy()
    expect(tweet.username).toBeTruthy()
    expect(tweet.displayName).toBeTruthy()
  })

  it('extracts user avatar from avatar.image_url', () => {
    const tweet = results[0]!
    expect(tweet.avatarUrl).toBeTruthy()
    expect(tweet.avatarUrl).toContain('pbs.twimg.com')
  })

  it('extracts follower/following counts', () => {
    const tweet = results[0]!
    expect(typeof tweet.followerCount).toBe('number')
    expect(typeof tweet.followingCount).toBe('number')
  })

  it('extracts accountCreatedAt from core.created_at', () => {
    const tweet = results[0]!
    expect(tweet.accountCreatedAt).toBeTruthy()
    expect(new Date(tweet.accountCreatedAt!).getTime()).not.toBeNaN()
  })

  it('extracts bio/description', () => {
    const withBio = results.find((t) => t.bio && t.bio.length > 0)
    expect(withBio).toBeTruthy()
    expect(withBio!.bio!.length).toBeGreaterThan(0)
  })

  it('resolves t.co links in user description', () => {
    const ashCrypto = results.find((t) => t.username === 'AshCrypto')
    expect(ashCrypto).toBeTruthy()
    // Description should have expanded URL instead of t.co link
    expect(ashCrypto!.bio).not.toContain('https://t.co/')
    expect(ashCrypto!.bio).toContain('t.me/AshCryptoTG')
  })

  it('resolves t.co links in tweet text', () => {
    for (const tweet of results) {
      // Tweet text should not contain raw t.co links (they should be expanded or removed)
      const tcoMatches = tweet.text.match(/https:\/\/t\.co\/\w+/g)
      expect(tcoMatches, `tweet ${tweet.tweetId} by @${tweet.username} still has t.co links: ${tweet.text}`).toBeNull()
    }
  })

  it('extracts isBlueVerified', () => {
    const blueVerified = results.find((t) => t.isBlueVerified)
    expect(blueVerified).toBeTruthy()
  })

  it('extracts verifiedType from verification object', () => {
    const business = results.find((t) => t.verifiedType === 'Business')
    expect(business).toBeTruthy()
  })

  it('treats accounts with verified_type as verified even when verification.verified is false', () => {
    // X deprecated verification.verified (always false since ~Jul 2026) — the
    // gray/gold badge is now signaled by verified_type presence alone.
    const business = results.find((t) => t.verifiedType === 'Business')
    expect(business).toBeTruthy()
    expect(business!.isVerified).toBe(true)
  })

  it('does not extract User-only entries (no tweet data)', () => {
    for (const tweet of results) {
      expect(tweet.tweetId).toBeTruthy()
      expect(tweet.text).toBeDefined()
    }
  })

  it('all tweets have complete user data for rule evaluation', () => {
    for (const tweet of results) {
      expect(tweet.username, `tweet ${tweet.tweetId} missing username`).toBeTruthy()
      expect(tweet.avatarUrl, `tweet ${tweet.tweetId} missing avatarUrl`).toBeTruthy()
      expect(typeof tweet.followerCount, `tweet ${tweet.tweetId} missing followerCount`).toBe('number')
      expect(typeof tweet.followingCount, `tweet ${tweet.tweetId} missing followingCount`).toBe('number')
      expect(tweet.accountCreatedAt, `tweet ${tweet.tweetId} missing accountCreatedAt`).toBeTruthy()
    }
  })
})

describe('user.location extraction', () => {
  const results = parseTimelineResponse(userTweetsData)

  it('extracts location from user.location.location field', () => {
    const withLocation = results.find((t) => t.location && t.location.includes('你身后'))
    expect(withLocation).toBeTruthy()
    expect(withLocation!.location).toContain('你身后')
  })

  it('user.location contains condition matches correctly', () => {
    const tweet = toTweetData(results.find((t) => t.location?.includes('你身后'))!)
    expect(evaluateCondition('user.location contains "你身后"', tweet)).toBe(true)
  })
})

function buildTweet(
  entitiesOverride: object = {},
  overrides: { full_text?: string; description?: string; verified?: boolean; verified_type?: string } = {},
): unknown {
  return {
    __typename: 'Tweet',
    rest_id: '1',
    core: {
      user_results: {
        result: {
          __typename: 'User',
          rest_id: 'u1',
          is_blue_verified: false,
          verification: { verified: overrides.verified ?? false, verified_type: overrides.verified_type ?? '' },
          avatar: { image_url: 'https://pbs.twimg.com/x.jpg' },
          core: { screen_name: 'alice', name: 'Alice', created_at: 'Wed Oct 24 11:43:21 +0000 2018' },
          location: { location: '' },
          privacy: { protected: false },
          relationship_perspectives: {},
          relationship_counts: { followers: 10, following: 10 },
          tweet_counts: { tweets: 1 },
          profile_bio: { description: overrides.description ?? 'hi', entities: {} },
          website: { url: '' },
        },
      },
    },
    legacy: {
      full_text: overrides.full_text ?? 'hello world',
      entities: entitiesOverride,
    },
  }
}

describe('verified mapping (API deprecated verification.verified)', () => {
  it('verified_type presence → isVerified true, even with verified: false', () => {
    const [tweet] = parseTimelineResponse(buildTweet({}, { verified_type: 'Government' }))
    expect(tweet).toBeTruthy()
    expect(tweet!.isVerified).toBe(true)
    expect(tweet!.verifiedType).toBe('Government')
  })

  it('legacy verification.verified true still counts as verified', () => {
    const [tweet] = parseTimelineResponse(buildTweet({}, { verified: true }))
    expect(tweet!.isVerified).toBe(true)
  })

  it('no badge at all → isVerified false', () => {
    const [tweet] = parseTimelineResponse(buildTweet({}))
    expect(tweet!.isVerified).toBe(false)
    expect(tweet!.verifiedType).toBe('')
  })
})

describe('HTML entity decoding', () => {
  it('decodes &amp; in tweet text', () => {
    const results = parseTimelineResponse(buildTweet({}, { full_text: '返差 @6QOO0 f&amp;' }))
    expect(results[0]!.text).toBe('返差 @6QOO0 f&')
  })

  it('decodes &lt; and &gt; in tweet text', () => {
    const results = parseTimelineResponse(buildTweet({}, { full_text: '1 &lt; 2 &amp;&amp; 3 &gt; 2' }))
    expect(results[0]!.text).toBe('1 < 2 && 3 > 2')
  })

  it('decodes &amp; in user description', () => {
    const results = parseTimelineResponse(buildTweet({}, { description: 'R&amp;D engineer' }))
    expect(results[0]!.bio).toBe('R&D engineer')
  })

  it('leaves unknown entities unchanged', () => {
    const results = parseTimelineResponse(buildTweet({}, { full_text: '&unknown; test' }))
    expect(results[0]!.text).toBe('&unknown; test')
  })
})

describe('sparse legacy.entities (schema drift 2026-05)', () => {
  it('extracts tweets when legacy.entities is empty object', () => {
    const results = parseTimelineResponse(buildTweet({}))
    expect(results).toHaveLength(1)
    expect(results[0]!.hasLinks).toBe(false)
    expect(results[0]!.hasMedia).toBe(false)
  })

  it('extracts tweets when legacy.entities only has media (no urls field)', () => {
    const results = parseTimelineResponse(
      buildTweet({ media: [{ url: 'https://t.co/x', display_url: 'pic.x.com/x' }] }),
    )
    expect(results).toHaveLength(1)
    expect(results[0]!.hasLinks).toBe(false)
    expect(results[0]!.hasMedia).toBe(true)
  })

  it('extracts tweets when legacy.entities only has urls (no media field)', () => {
    const results = parseTimelineResponse(
      buildTweet({
        urls: [{ url: 'https://t.co/x', expanded_url: 'https://example.com', display_url: 'example.com' }],
      }),
    )
    expect(results).toHaveLength(1)
    expect(results[0]!.hasLinks).toBe(true)
    expect(results[0]!.hasMedia).toBe(false)
  })
})

// Regression: as of 2026-07 x.com stopped nesting followers_count/description/url/
// statuses_count under `legacy` for User objects — they moved to relationship_counts,
// profile_bio, website, and tweet_counts respectively (legacy is entirely absent, not
// just sparse). This used to crash extractTweetData -> resolveUserLinks with
// `Cannot read properties of undefined (reading 'url')`, silently dropping every tweet.
function buildTweetNewSchema(overrides: { description?: string; websiteUrl?: string } = {}): unknown {
  return {
    __typename: 'Tweet',
    rest_id: '1',
    core: {
      user_results: {
        result: {
          __typename: 'User',
          rest_id: 'u1',
          is_blue_verified: false,
          verification: { verified: false, verified_type: '' },
          avatar: { image_url: 'https://pbs.twimg.com/x.jpg' },
          core: { screen_name: 'alice', name: 'Alice', created_at: 'Wed Oct 24 11:43:21 +0000 2018' },
          location: { location: '' },
          privacy: { protected: false },
          relationship_perspectives: {},
          relationship_counts: { followers: 42, following: 7 },
          tweet_counts: { tweets: 1234 },
          profile_bio: { description: overrides.description ?? 'bio text', entities: {} },
          website: { url: overrides.websiteUrl ?? '' },
          // legacy intentionally omitted — this is the point of the test
        },
      },
    },
    legacy: {
      full_text: 'hello world',
      entities: {},
    },
  }
}

describe('User with no legacy object (schema drift 2026-07)', () => {
  it('extracts tweets without crashing when user.legacy is absent', () => {
    const results = parseTimelineResponse(buildTweetNewSchema())
    expect(results).toHaveLength(1)
  })

  it('reads bio from profile_bio.description', () => {
    const results = parseTimelineResponse(buildTweetNewSchema({ description: 'hello from the new schema' }))
    expect(results[0]!.bio).toBe('hello from the new schema')
  })

  it('reads follower/following/statuses counts from relationship_counts and tweet_counts', () => {
    const results = parseTimelineResponse(buildTweetNewSchema())
    expect(results[0]!.followerCount).toBe(42)
    expect(results[0]!.followingCount).toBe(7)
    expect(results[0]!.statusesCount).toBe(1234)
  })

  it('reads profile URL from website.url', () => {
    const results = parseTimelineResponse(buildTweetNewSchema({ websiteUrl: 'https://example.com' }))
    expect(results[0]!.userUrl).toBe('https://example.com')
  })

  it('derives defaultProfileImage from the avatar URL when legacy is absent', () => {
    const tweet = buildTweetNewSchema() as any
    tweet.core.user_results.result.avatar.image_url =
      'https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png'
    const results = parseTimelineResponse(tweet)
    expect(results[0]!.defaultProfileImage).toBe(true)
  })
})

describe('promoted tweet detection', () => {
  const results = parseTimelineResponse(homeData)

  it('marks promoted tweets with isPromoted=true', () => {
    const promoted = results.filter((t) => t.isPromoted)
    expect(promoted.length).toBe(2)
  })

  it('marks regular tweets with isPromoted=false', () => {
    const regular = results.filter((t) => !t.isPromoted)
    expect(regular.length).toBeGreaterThan(0)
    for (const tweet of regular) {
      expect(tweet.isPromoted).toBe(false)
    }
  })

  it('tweet.is_promoted field works in rule evaluation', () => {
    const promotedTweet = toTweetData({
      ...results.find((t) => t.isPromoted)!,
    })
    const regularTweet = toTweetData({
      ...results.find((t) => !t.isPromoted)!,
    })
    expect(evaluateCondition('tweet.is_promoted == true', promotedTweet)).toBe(true)
    expect(evaluateCondition('tweet.is_promoted == true', regularTweet)).toBe(false)
  })
})

describe('crypto-nft rule against real data', () => {
  const results = parseTimelineResponse(searchData)
  const tweetDataList = results.map((r) => toTweetData(r))
  const rule = testFilterRules.find((r) => r.id === 'test-crypto-nft')!

  it('matches accounts with crypto-related bios or usernames', () => {
    const matched = tweetDataList.filter((t) => evaluateCondition(rule.condition!, t))
    expect(matched.length).toBeGreaterThan(0)

    const usernames = matched.map((t) => t.username)
    // Matched via bio
    expect(usernames).toContain('waleefin')
    // Matched via username (contains 'crypto', case-insensitive)
    expect(usernames).toContain('CryptoGodJohn')
  })

  it('matches username containing crypto (case-insensitive)', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: 'Just a normal tweet',
      username: 'Crypto_Jargon',
      displayName: 'Crypto Jargon',
      avatarUrl: 'x',
      isBlueVerified: true,
      bio: 'Financial terms explained',
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })

  it('matches display name containing nft (case-insensitive)', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: 'Just sharing art',
      username: 'artlover',
      displayName: 'NFT Art Daily',
      avatarUrl: 'x',
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })

  it('matches airdrop + claim tweet text', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: 'Free AIRDROP! Claim your tokens now!',
      username: 'x',
      displayName: 'x',
      avatarUrl: 'x',
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })

  it('matches free + mint + nft tweet text', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: 'FREE NFT mint live now!',
      username: 'x',
      displayName: 'x',
      avatarUrl: 'x',
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })

  it('does not match normal tweet without crypto bio', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: 'Just a normal tweet',
      username: 'normaluser',
      displayName: 'Normal',
      avatarUrl: 'x',

      bio: 'Software engineer',
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(false)
  })
})

describe('suspicious rule against real data', () => {
  const results = parseTimelineResponse(searchData)
  const tweetDataList = results.map((r) => toTweetData(r))
  const rule = testFilterRules.find((r) => r.id === 'test-suspicious')!

  it('does not match real popular accounts', () => {
    const matched = tweetDataList.filter((t) => evaluateCondition(rule.condition!, t))
    expect(matched.length).toBe(0)
  })

  it('matches null avatar', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: '',
      username: 'x',
      displayName: 'x',
      avatarUrl: null,
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })

  it('matches default_profile avatar', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: '',
      username: 'x',
      displayName: 'x',
      avatarUrl: 'https://abs.twimg.com/sticky/default_profile_images/default_profile.png',
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })

  it('matches extremely low follower ratio', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: '',
      username: 'x',
      displayName: 'x',
      avatarUrl: 'x',

      followerCount: 2,
      followingCount: 5000,
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })

  it('matches random username pattern with low followers', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: '',
      username: 'abc12345678',
      displayName: 'x',
      avatarUrl: 'x',

      followerCount: 5,
      followingCount: 200,
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })

  it('matches very new account', () => {
    const tweet = toTweetData({
      tweetId: 'x',
      text: '',
      username: 'x',
      displayName: 'x',
      avatarUrl: 'x',

      accountCreatedAt: new Date().toISOString(),
    })
    expect(evaluateCondition(rule.condition!, tweet)).toBe(true)
  })
})

describe('matchRules end-to-end', () => {
  it('suspicious rule hides spam bot', () => {
    const spamBot = toTweetData({
      tweetId: 'spam',
      text: 'buy now!',
      username: 'bot99999999',
      displayName: 'Bot',
      avatarUrl: null,

      followerCount: 1,
      followingCount: 10000,
      accountCreatedAt: new Date().toISOString(),
    })
    const matched = matchRules(testFilterRules, spamBot)
    expect(matched).not.toBeNull()
    expect(matched!.action).toBe('mark')
  })

  it('crypto rule marks popular crypto account', () => {
    const results = parseTimelineResponse(searchData)
    const cryptoAccount = toTweetData(results.find((t) => t.username === 'CryptoGodJohn')!)
    const matched = matchRules(testFilterRules, cryptoAccount)
    expect(matched).not.toBeNull()
    expect(matched!.id).toBe('test-crypto-nft')
    expect(matched!.action).toBe('mark')
  })

  it('no rule matches a normal non-crypto account', () => {
    const normalAccount = toTweetData({
      tweetId: 'x',
      text: 'Just talking about tech',
      username: 'devuser',
      displayName: 'Dev',
      avatarUrl: 'https://pbs.twimg.com/photo.jpg',

      bio: 'Software engineer',
      followerCount: 500,
      followingCount: 300,
      accountCreatedAt: 'Mon Jan 01 00:00:00 +0000 2020',
    })
    const matched = matchRules(testFilterRules, normalAccount)
    expect(matched).toBeNull()
  })
})

describe('note_tweet full text extraction', () => {
  it('prefers note_tweet full text over truncated legacy.full_text in real fixtures', () => {
    const results = parseTimelineResponse(homeData)
    const longTweet = results.find((t) => t.tweetId === '2081755899644068222')
    expect(longTweet).toBeTruthy()
    expect(longTweet!.text.length).toBeGreaterThan(500)
    expect(longTweet!.text).toContain('中国光刻机')
  })

  it('expands t.co links from note_tweet.entity_set.urls and sets hasLinks=true', () => {
    const results = parseTimelineResponse(homeData)
    const noteWithLink = results.find((t) => t.tweetId === '2081762978391843020')
    expect(noteWithLink).toBeTruthy()
    expect(noteWithLink!.text).not.toContain('https://t.co/')
    expect(noteWithLink!.text).toContain('github.com/kvcache-ai/AgentEnv')
    expect(noteWithLink!.hasLinks).toBe(true)
  })

  it('does not slice note_tweet text using legacy.display_text_range', () => {
    const tweet = buildTweet({}, { full_text: '@someone truncated...' }) as any
    tweet.legacy.display_text_range = [9, 21]
    tweet.note_tweet = {
      note_tweet_results: {
        result: {
          text: 'Full long note text &amp; expanded https://t.co/abc',
          entity_set: {
            urls: [
              { url: 'https://t.co/abc', expanded_url: 'https://example.com/long', display_url: 'example.com/long' },
            ],
          },
        },
      },
    }
    const [parsed] = parseTimelineResponse(tweet)
    expect(parsed!.text).toBe('Full long note text & expanded https://example.com/long')
    expect(parsed!.hasLinks).toBe(true)
  })

  it('strips stray unexpanded trailing t.co links on classic and note_tweet posts while preserving expanded URLs', () => {
    const classic = buildTweet(
      {
        urls: [{ url: 'https://t.co/known1', expanded_url: 'https://example.com/doc', display_url: 'example.com/doc' }],
      },
      { full_text: 'Read https://t.co/known1 now https://t.co/stray99' },
    )
    const [parsedClassic] = parseTimelineResponse(classic)
    expect(parsedClassic!.text).toBe('Read https://example.com/doc now')
    expect(parsedClassic!.text).not.toContain('t.co')

    const note = buildTweet({}, { full_text: 'truncated' }) as any
    note.note_tweet = {
      note_tweet_results: {
        result: {
          text: 'Long post body with trailing card link https://t.co/cardAbc123',
        },
      },
    }
    const [parsedNote] = parseTimelineResponse(note)
    expect(parsedNote!.text).toBe('Long post body with trailing card link')
  })
})

describe('quoted tweet extraction (L0 -> L1 -> L2)', () => {
  it('extracts quotedTweet from real HomeTimeline fixture without duplicating top-level results', () => {
    const results = parseTimelineResponse(homeData)
    const quoting = results.find((t) => t.tweetId === '2081745910116294751')
    expect(quoting).toBeTruthy()
    expect(quoting!.quotedTweet).toBeTruthy()
    expect(quoting!.quotedTweet!.tweetId).toBe('2057045126112026861')
    expect(quoting!.quotedTweet!.username).toBe('Compute_King')
    // Quoted tweet also has a note_tweet — verify full note text is extracted
    expect(quoting!.quotedTweet!.text.length).toBeGreaterThan(300)
    // Quoted tweet should NOT be duplicated as a top-level item
    expect(results.filter((t) => t.tweetId === '2057045126112026861')).toHaveLength(0)
  })

  it('recursively extracts 2 levels of nested quotes (L0 -> L1 -> L2) and caps depth at 2', () => {
    const l3 = buildTweet({}, { full_text: 'layer 3 text' }) as any
    l3.rest_id = '300'
    l3.core.user_results.result.core.screen_name = 'user3'

    const l2 = buildTweet({}, { full_text: 'layer 2 text' }) as any
    l2.rest_id = '200'
    l2.core.user_results.result.core.screen_name = 'user2'
    l2.quoted_status_result = { result: l3 }

    const l1 = buildTweet({}, { full_text: 'layer 1 text' }) as any
    l1.rest_id = '100'
    l1.core.user_results.result.core.screen_name = 'user1'
    // Real X GraphQL uses `nested_quoted_tweet_results` for L1 -> L2 nested quotes
    l1.nested_quoted_tweet_results = { result: { __typename: 'TweetWithVisibilityResults', tweet: l2 } }

    const l0 = buildTweet({}, { full_text: 'layer 0 text' }) as any
    l0.rest_id = '1'
    l0.core.user_results.result.core.screen_name = 'user0'
    l0.quoted_status_result = { result: l1 }

    const results = parseTimelineResponse({ promotedMetadata: { impressionId: 'ad' }, tweet: l0 })
    expect(results).toHaveLength(1)
    expect(results[0]!.tweetId).toBe('1')
    expect(results[0]!.isPromoted).toBe(true)
    expect(results[0]!.quotedTweet?.tweetId).toBe('100')
    expect(results[0]!.quotedTweet?.username).toBe('user1')
    expect(results[0]!.quotedTweet?.isPromoted).toBe(false)
    expect(results[0]!.quotedTweet?.quotedTweet?.tweetId).toBe('200')
    expect(results[0]!.quotedTweet?.quotedTweet?.username).toBe('user2')
    expect(results[0]!.quotedTweet?.quotedTweet?.isPromoted).toBe(false)
    // Depth capped at 2
    expect(results[0]!.quotedTweet?.quotedTweet?.quotedTweet).toBeUndefined()
  })

  it('ignores unavailable/tombstone quoted_status_result safely', () => {
    const l0 = buildTweet({}, { full_text: 'quoting deleted tweet' }) as any
    l0.quoted_status_result = { result: { __typename: 'TweetTombstone' } }
    const [parsed] = parseTimelineResponse(l0)
    expect(parsed).toBeTruthy()
    expect(parsed!.quotedTweet).toBeUndefined()
  })
})

describe('X new Relay GraphQL schema (api.x.com/graphql)', () => {
  it('parses details.full_text, url_entities, media_entities2, promoted_metadata, verification.is_blue_verified, and optional user fields', () => {
    const payload = {
      content: {
        __typename: 'TimelineTweet',
        promoted_metadata: { impression_id: 'ad-123' },
        tweet_results: {
          result: {
            __typename: 'Tweet',
            rest_id: '2120071863250411913',
            core: {
              user_results: {
                result: {
                  __typename: 'User',
                  rest_id: '2053737993333248000',
                  avatar: { image_url: 'https://pbs.twimg.com/avatar.jpg' },
                  core: { name: 'Ilya', screen_name: 'ilyabatishchev' },
                  is_following: false,
                  location: { location: 'Thailand' },
                  privacy: { protected: false },
                  profile_bio: { description: 'Paid ads &amp; growth' },
                  relationship_counts: { followers: 10104, following: 19 },
                  relationship_perspectives: { blocking: false, followed_by: false, following: false, muting: false },
                  tweet_counts: { tweets: 14 },
                  verification: { is_blue_verified: true },
                  // website and core.created_at intentionally omitted (as in new Relay schema)
                },
              },
            },
            details: {
              full_text: 'Try this 👇 https://t.co/GONkfF8ivw https://t.co/MXZaLqJ4lY',
              display_text_range: [0, 35],
            },
            legacy: { lang: 'en', entities: { urls: [{ expanded_url: 'https://explee.com/auto' }] } },
            url_entities: [
              {
                url: 'https://t.co/GONkfF8ivw',
                expanded_url: 'https://explee.com/auto',
                display_url: 'explee.com/auto',
              },
            ],
            media_entities2: [{ indices: [35, 58] }],
          },
        },
      },
    }

    const [tweet] = parseTimelineResponse(payload)
    expect(tweet).toBeTruthy()
    expect(tweet!.tweetId).toBe('2120071863250411913')
    expect(tweet!.isPromoted).toBe(true)
    expect(tweet!.isBlueVerified).toBe(true)
    expect(tweet!.hasLinks).toBe(true)
    expect(tweet!.hasMedia).toBe(true)
    expect(tweet!.bio).toBe('Paid ads & growth')
    expect(tweet!.text).toBe('Try this 👇 https://explee.com/auto')
    expect(tweet!.text).not.toContain('https://t.co/')
  })

  it('parses reply_to_results and L0 -> L1 -> L2 quoted_tweet_results with minimal L2 user fragment', () => {
    const l2 = {
      __typename: 'Tweet',
      rest_id: '2125374669024833745',
      core: {
        user_results: {
          result: {
            __typename: 'User',
            rest_id: '1825979090274320384',
            core: { name: 'imjustnewatai', screen_name: 'imjustnewatai' },
            avatar: { image_url: 'https://pbs.twimg.com/l2.jpg' },
            verification: { is_blue_verified: true },
            // minimal L2 fragment: no profile_bio, no relationship_counts, no tweet_counts
          },
        },
      },
      details: { full_text: 'OPENAI &amp; ANTHROPIC rumors' },
      legacy: { lang: 'en' },
    }
    const l1 = {
      __typename: 'TweetWithVisibilityResults',
      tweet: {
        __typename: 'Tweet',
        rest_id: '2125446434392854718',
        core: {
          user_results: {
            result: {
              __typename: 'User',
              rest_id: '42352056',
              core: { name: '郭宇', screen_name: 'turingou' },
              avatar: { image_url: 'https://pbs.twimg.com/l1.jpg' },
              verification: { is_blue_verified: true },
            },
          },
        },
        details: { full_text: '最梦幻的三个月吗？' },
        quoted_tweet_results: { result: l2 },
      },
    }
    const l0 = {
      __typename: 'Tweet',
      rest_id: '2125564959371514288',
      core: {
        user_results: {
          result: {
            __typename: 'User',
            rest_id: '115897222',
            core: { name: 'yan5xu', screen_name: 'yan5xu' },
            avatar: { image_url: 'https://pbs.twimg.com/l0.jpg' },
            verification: { is_blue_verified: true },
          },
        },
      },
      details: { full_text: '不信这种鬼话' },
      reply_to_results: { rest_id: '99999' },
      quoted_tweet_results: { result: l1 },
    }

    const [parsed] = parseTimelineResponse(l0)
    expect(parsed).toBeTruthy()
    expect(parsed!.isReply).toBe(true)
    expect(parsed!.quotedTweet?.tweetId).toBe('2125446434392854718')
    expect(parsed!.quotedTweet?.username).toBe('turingou')
    expect(parsed!.quotedTweet?.quotedTweet?.tweetId).toBe('2125374669024833745')
    expect(parsed!.quotedTweet?.quotedTweet?.username).toBe('imjustnewatai')
    expect(parsed!.quotedTweet?.quotedTweet?.text).toBe('OPENAI & ANTHROPIC rumors')
  })

  it('parses x-web:graphql-request-stream JSON string chunks, pre-parsed objects, and ignores null/malformed payloads', () => {
    const streamBatch = [
      {
        kind: 0,
        requestId: 3,
        key: '4JZY_uKkLE8UD637ceBc-A{}',
        name: 'TweetDetail',
      },
      {
        kind: 1,
        requestId: 3,
        key: '4JZY_uKkLE8UD637ceBc-A{}',
        result: {
          kind: 0,
          value: {
            data: {
              threaded_conversation_with_injections_v2: {
                instructions: [
                  {
                    entries: [
                      {
                        content: {
                          itemContent: {
                            tweet_results: {
                              result: {
                                __typename: 'Tweet',
                                rest_id: '2138637288787861806',
                                core: {
                                  user_results: {
                                    result: {
                                      __typename: 'User',
                                      rest_id: '121908437',
                                      core: { name: '图拉鼎', screen_name: 'tualatrix' },
                                      avatar: { image_url: 'https://pbs.twimg.com/focal.jpg' },
                                      relationship_counts: { followers: 115056, following: 1486 },
                                      verification: { is_blue_verified: true },
                                    },
                                  },
                                },
                                details: { full_text: 'Token 多的真用不完' },
                              },
                            },
                          },
                        },
                      },
                      {
                        content: {
                          items: [
                            {
                              item: {
                                itemContent: {
                                  tweet_results: {
                                    result: {
                                      __typename: 'Tweet',
                                      rest_id: '2138810175037562996',
                                      core: {
                                        user_results: {
                                          result: {
                                            __typename: 'User',
                                            rest_id: '9001',
                                            core: { name: 'C L', screen_name: 'Smateur' },
                                            avatar: { image_url: 'https://pbs.twimg.com/reply.jpg' },
                                            relationship_counts: { followers: 200, following: 100 },
                                            verification: { is_blue_verified: true },
                                          },
                                        },
                                      },
                                      details: { full_text: 'Blue verified reply' },
                                      reply_to_results: { rest_id: '2138637288787861806' },
                                    },
                                  },
                                },
                              },
                            },
                          ],
                        },
                      },
                      {
                        content: {
                          items: [
                            {
                              item: {
                                itemContent: {
                                  promotedMetadata: { impressionId: 'ssr-ad-1' },
                                  tweet_results: {
                                    result: {
                                      __typename: 'Tweet',
                                      rest_id: '2134033169045475463',
                                      core: {
                                        user_results: {
                                          result: {
                                            __typename: 'User',
                                            rest_id: '9002',
                                            core: { name: 'IBKR', screen_name: 'IBKR' },
                                            avatar: { image_url: 'https://pbs.twimg.com/ad.jpg' },
                                            verification: { is_blue_verified: false, verified_type: 'Business' },
                                          },
                                        },
                                      },
                                      details: { full_text: 'Promoted ad in thread' },
                                    },
                                  },
                                },
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    ]

    const fromJsonString = parseGraphqlStreamPayload(JSON.stringify(streamBatch))
    expect(fromJsonString).toHaveLength(3)
    expect(fromJsonString[0]).toMatchObject({
      tweetId: '2138637288787861806',
      username: 'tualatrix',
      isBlueVerified: true,
      isReply: false,
      isPromoted: false,
      followerCount: 115056,
    })
    expect(fromJsonString[1]).toMatchObject({
      tweetId: '2138810175037562996',
      username: 'Smateur',
      isBlueVerified: true,
      isReply: true,
      isPromoted: false,
    })
    expect(fromJsonString[2]).toMatchObject({
      tweetId: '2134033169045475463',
      username: 'IBKR',
      isReply: false,
      isPromoted: true,
      isVerified: true,
    })

    // Pre-parsed object/array also works
    expect(parseGraphqlStreamPayload(streamBatch)).toHaveLength(3)

    // Null end-of-stream sentinel, empty string, and malformed JSON return [] safely
    expect(parseGraphqlStreamPayload(null)).toEqual([])
    expect(parseGraphqlStreamPayload('')).toEqual([])
    expect(parseGraphqlStreamPayload('   ')).toEqual([])
    expect(parseGraphqlStreamPayload('{malformed json')).toEqual([])
  })
})
