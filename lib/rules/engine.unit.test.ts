import { describe, it, expect, vi } from 'vitest'
import { evaluateCondition, matchRules, compileRules, matchCompiledRules } from './engine'
import { getRuleFields } from './expr'
import type { EvalContext } from './expr'
import type { TweetData } from '@/lib/extract/types'
import type { FilterRule } from './types'

function makeTweet(overrides: Partial<TweetData> = {}): TweetData {
  return {
    element: null as any,
    tweetId: '123',
    text: 'Hello world',
    username: 'testuser',
    displayName: 'Test User',
    avatarUrl: 'https://pbs.twimg.com/profile_images/abc/photo.jpg',
    isBlueVerified: false,
    isVerified: false,
    isReply: false,
    hasLinks: false,
    hasMedia: false,
    ...overrides,
  }
}

describe('evaluateCondition', () => {
  it('contains — case-insensitive match', () => {
    expect(evaluateCondition("tweet.text contains 'hello'", makeTweet({ text: 'HELLO world' }))).toBe(true)
    expect(evaluateCondition("tweet.text contains 'hello'", makeTweet({ text: 'goodbye' }))).toBe(false)
  })

  it('matches — regex pattern', () => {
    expect(evaluateCondition("tweet.text matches '\\d{3,}'", makeTweet({ text: 'code 1234' }))).toBe(true)
    expect(evaluateCondition("tweet.text matches '\\d{3,}'", makeTweet({ text: 'no digits' }))).toBe(false)
  })

  it('matches — invalid regex returns false', () => {
    expect(evaluateCondition("tweet.text matches '[invalid'", makeTweet())).toBe(false)
  })

  it('contains — all keywords must match (chained &&)', () => {
    const expr = "tweet.text contains 'free' && tweet.text contains 'mint' && tweet.text contains 'nft'"
    expect(evaluateCondition(expr, makeTweet({ text: 'Free NFT mint today!' }))).toBe(true)
    expect(evaluateCondition(expr, makeTweet({ text: 'Free NFT giveaway' }))).toBe(false)
  })

  it('follower ratio — below threshold', () => {
    const expr = 'user.followers / user.following < 0.01'
    expect(evaluateCondition(expr, makeTweet({ followerCount: 1, followingCount: 5000 }))).toBe(true)
    expect(evaluateCondition(expr, makeTweet({ followerCount: 100, followingCount: 200 }))).toBe(false)
  })

  it('follower ratio — missing data returns false (null propagation)', () => {
    const expr = 'user.followers / user.following < 0.01'
    expect(evaluateCondition(expr, makeTweet())).toBe(false)
  })

  it('follower ratio — zero following returns false (Infinity)', () => {
    const expr = 'user.followers / user.following < 0.01'
    expect(evaluateCondition(expr, makeTweet({ followerCount: 0, followingCount: 0 }))).toBe(false)
  })

  it('days_since — very new account', () => {
    const expr = 'days_since(user.created_at) < 7'
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const oldDate = new Date('2020-01-01').toISOString()
    expect(evaluateCondition(expr, makeTweet({ accountCreatedAt: yesterday }))).toBe(true)
    expect(evaluateCondition(expr, makeTweet({ accountCreatedAt: oldDate }))).toBe(false)
  })

  it('days_since — missing data returns false (Infinity < 7 is false)', () => {
    const expr = 'days_since(user.created_at) < 7'
    expect(evaluateCondition(expr, makeTweet())).toBe(false)
  })

  it('is_null — null avatar', () => {
    expect(evaluateCondition('is_null(user.avatar)', makeTweet({ avatarUrl: null }))).toBe(true)
    expect(
      evaluateCondition(
        'is_null(user.avatar)',
        makeTweet({ avatarUrl: 'https://pbs.twimg.com/profile_images/abc/photo.jpg' }),
      ),
    ).toBe(false)
  })

  it('no avatar — null or default_profile', () => {
    const expr = "is_null(user.avatar) || user.avatar contains 'default_profile'"
    expect(evaluateCondition(expr, makeTweet({ avatarUrl: null }))).toBe(true)
    expect(
      evaluateCondition(
        expr,
        makeTweet({ avatarUrl: 'https://abs.twimg.com/sticky/default_profile_images/default_profile.png' }),
      ),
    ).toBe(true)
    expect(
      evaluateCondition(expr, makeTweet({ avatarUrl: 'https://pbs.twimg.com/profile_images/abc/photo.jpg' })),
    ).toBe(false)
  })

  it('bio contains — case-insensitive', () => {
    expect(evaluateCondition("user.description contains 'crypto'", makeTweet({ bio: 'Crypto enthusiast' }))).toBe(true)
    expect(evaluateCondition("user.description contains 'crypto'", makeTweet({ bio: 'Software developer' }))).toBe(
      false,
    )
    expect(evaluateCondition("user.description contains 'crypto'", makeTweet())).toBe(false) // null bio
  })

  it('equality — boolean comparison', () => {
    expect(evaluateCondition('user.blue_verified == false', makeTweet({ isBlueVerified: false }))).toBe(true)
    expect(evaluateCondition('user.blue_verified == false', makeTweet({ isBlueVerified: true }))).toBe(false)
  })

  it('user.verified — gray/gold badge (verified_type), independent of blue', () => {
    expect(
      evaluateCondition('user.verified == true', makeTweet({ isVerified: true, verifiedType: 'Government' })),
    ).toBe(true)
    expect(evaluateCondition('user.verified == true', makeTweet({ isVerified: true, verifiedType: 'Business' }))).toBe(
      true,
    )
    expect(evaluateCondition('user.verified == true', makeTweet({ isVerified: false }))).toBe(false)
    // blue-only account is NOT user.verified
    expect(evaluateCondition('user.verified == true', makeTweet({ isBlueVerified: true, isVerified: false }))).toBe(
      false,
    )
  })

  it('user.verified_type — matches Business/Government', () => {
    expect(evaluateCondition('user.verified_type == "Business"', makeTweet({ verifiedType: 'Business' }))).toBe(true)
    expect(evaluateCondition('user.verified_type == "Government"', makeTweet({ verifiedType: 'Government' }))).toBe(
      true,
    )
    expect(evaluateCondition('user.verified_type == "Business"', makeTweet({ verifiedType: 'Government' }))).toBe(false)
    expect(evaluateCondition('user.verified_type == "Business"', makeTweet())).toBe(false) // null → false
  })

  it('tweet.id — exact tweet match', () => {
    expect(evaluateCondition('tweet.id == "123"', makeTweet({ tweetId: '123' }))).toBe(true)
    expect(evaluateCondition('tweet.id == "999"', makeTweet({ tweetId: '123' }))).toBe(false)
  })

  it('username matches — regex', () => {
    const expr = "user.screen_name matches '^[a-zA-Z]+\\d{8,}$'"
    expect(evaluateCondition(expr, makeTweet({ username: 'abc12345678' }))).toBe(true)
    expect(evaluateCondition(expr, makeTweet({ username: 'realuser' }))).toBe(false)
  })

  it('matches — unicode property escapes (emoji)', () => {
    const emojiOnly = "tweet.text matches '^(@\\\\w+\\\\s+)*[\\\\p{Emoji}\\\\p{Emoji_Component}\\\\s]+$'"
    expect(evaluateCondition(emojiOnly, makeTweet({ text: '😄\n🧊' }))).toBe(true)
    expect(evaluateCondition(emojiOnly, makeTweet({ text: '🍊🤮\n🐒\n💩' }))).toBe(true)
    expect(evaluateCondition(emojiOnly, makeTweet({ text: '@caiyue5 👺🛥️\n\n🎤\n\n💗' }))).toBe(true)
    expect(evaluateCondition(emojiOnly, makeTweet({ text: '👨‍👩‍👧' }))).toBe(true)
    expect(evaluateCondition(emojiOnly, makeTweet({ text: 'hello 😄' }))).toBe(false)
    expect(evaluateCondition(emojiOnly, makeTweet({ text: '你好' }))).toBe(false)
  })

  it('&& — all must match', () => {
    const expr = "tweet.text contains 'hello' && user.blue_verified == false"
    expect(evaluateCondition(expr, makeTweet({ text: 'hello world', isBlueVerified: false }))).toBe(true)
    expect(evaluateCondition(expr, makeTweet({ text: 'hello world', isBlueVerified: true }))).toBe(false)
    expect(evaluateCondition(expr, makeTweet({ text: 'goodbye', isBlueVerified: false }))).toBe(false)
  })

  it('|| — any can match', () => {
    const expr = "tweet.text contains 'hello' || tweet.text contains 'goodbye'"
    expect(evaluateCondition(expr, makeTweet({ text: 'hello' }))).toBe(true)
    expect(evaluateCondition(expr, makeTweet({ text: 'goodbye' }))).toBe(true)
    expect(evaluateCondition(expr, makeTweet({ text: 'neither' }))).toBe(false)
  })

  it('nested composite — (or) && comparison', () => {
    const expr =
      "(user.description contains 'crypto' || user.description contains 'web3') && user.followers / user.following < 0.05"
    expect(evaluateCondition(expr, makeTweet({ bio: 'Crypto trader', followerCount: 1, followingCount: 100 }))).toBe(
      true,
    )
    expect(evaluateCondition(expr, makeTweet({ bio: 'Web3 builder', followerCount: 1, followingCount: 100 }))).toBe(
      true,
    )
    expect(evaluateCondition(expr, makeTweet({ bio: 'Crypto trader', followerCount: 100, followingCount: 100 }))).toBe(
      false,
    )
  })

  it('unary not — negation', () => {
    expect(evaluateCondition('!user.blue_verified', makeTweet({ isBlueVerified: false }))).toBe(true)
    expect(evaluateCondition('!user.blue_verified', makeTweet({ isBlueVerified: true }))).toBe(false)
  })

  it('arithmetic — addition and multiplication', () => {
    expect(
      evaluateCondition('user.followers + user.following > 100', makeTweet({ followerCount: 50, followingCount: 60 })),
    ).toBe(true)
    expect(evaluateCondition('user.followers * 2 < 10', makeTweet({ followerCount: 3, followingCount: 0 }))).toBe(true)
  })

  it('len — string length', () => {
    expect(evaluateCondition('len(user.screen_name) > 10', makeTweet({ username: 'abc12345678' }))).toBe(true)
    expect(evaluateCondition('len(user.screen_name) > 10', makeTweet({ username: 'short' }))).toBe(false)
  })

  it('lower — lowercase', () => {
    expect(evaluateCondition("lower(user.name) == 'test user'", makeTweet({ displayName: 'Test User' }))).toBe(true)
  })

  it('null equality', () => {
    expect(evaluateCondition('user.description == null', makeTweet())).toBe(true)
    expect(evaluateCondition('user.description != null', makeTweet({ bio: 'hello' }))).toBe(true)
  })

  it('in_list — matches username in list (case-insensitive)', () => {
    const ctx: EvalContext = {
      lists: new Map([['blocklist', new Set(['spammer', 'baduser', 'testuser'])]]),
    }
    expect(evaluateCondition('in_list(user.screen_name, "blocklist")', makeTweet({ username: 'TestUser' }), ctx)).toBe(
      true,
    )
    expect(evaluateCondition('in_list(user.screen_name, "blocklist")', makeTweet({ username: 'gooduser' }), ctx)).toBe(
      false,
    )
  })

  it('in_list — unknown list returns false (caught error)', () => {
    const ctx: EvalContext = { lists: new Map() }
    expect(evaluateCondition('in_list(user.screen_name, "nonexistent")', makeTweet(), ctx)).toBe(false)
  })

  it('in_list — null value returns false', () => {
    const ctx: EvalContext = {
      lists: new Map([['mylist', new Set(['something'])]]),
    }
    expect(evaluateCondition('in_list(user.description, "mylist")', makeTweet(), ctx)).toBe(false)
  })

  it('in_list — works without context (backward compat)', () => {
    // Without context, unknown list → error → false
    expect(evaluateCondition('in_list(user.screen_name, "blocklist")', makeTweet())).toBe(false)
  })

  it('invalid expression returns false', () => {
    expect(evaluateCondition('this is not valid !!!', makeTweet())).toBe(false)
  })

  it('unknown variable returns false', () => {
    expect(evaluateCondition('foo.bar == 1', makeTweet())).toBe(false)
  })
})

describe('matchRules', () => {
  const rules: FilterRule[] = [
    {
      id: 'r1',
      platform: 'x',
      name: 'Keyword',
      enabled: true,
      condition: "tweet.text contains 'spam'",
      action: 'mark',
      defaultAction: 'mark',
      stats: { matched: 0 },
    },
    {
      id: 'r2',
      platform: 'x',
      name: 'No Avatar',
      enabled: true,
      condition: 'is_null(user.avatar)',
      action: 'hide',
      defaultAction: 'hide',
      stats: { matched: 0 },
    },
    {
      id: 'r3',
      platform: 'x',
      name: 'Disabled',
      enabled: false,
      condition: "tweet.text contains 'hello'",
      action: 'mark',
      defaultAction: 'mark',
      stats: { matched: 0 },
    },
  ]

  it('returns highest-priority matching rule (hide > mark)', () => {
    const result = matchRules(rules, makeTweet({ text: 'this is spam', avatarUrl: null }))
    expect(result?.id).toBe('r2')
  })

  it('skips disabled rules', () => {
    const result = matchRules(rules, makeTweet({ text: 'hello world' }))
    expect(result).toBeNull()
  })

  it('returns null when no rules match', () => {
    const result = matchRules(rules, makeTweet({ text: 'normal tweet' }))
    expect(result).toBeNull()
  })

  it('matches second rule when first does not match', () => {
    const result = matchRules(rules, makeTweet({ text: 'normal', avatarUrl: null }))
    expect(result?.id).toBe('r2')
  })

  it('matches rule with in_list using context', () => {
    const listRules: FilterRule[] = [
      {
        id: 'r-list',
        platform: 'x',
        name: 'Blocklist',
        enabled: true,
        condition: 'in_list(user.screen_name, "blocklist")',
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
    ]
    const ctx: EvalContext = {
      lists: new Map([['blocklist', new Set(['spammer', 'badactor'])]]),
    }
    expect(matchRules(listRules, makeTweet({ username: 'spammer' }), ctx)?.id).toBe('r-list')
    expect(matchRules(listRules, makeTweet({ username: 'gooduser' }), ctx)).toBeNull()
  })
})

describe('compileRules & matchCompiledRules', () => {
  it('compileRules creates Sets from screenNames', () => {
    const rules: FilterRule[] = [
      {
        id: 'r1',
        platform: 'x',
        name: 'List',
        enabled: true,
        screenNames: ['alice', 'bob'],
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
      {
        id: 'r2',
        platform: 'x',
        name: 'Cond',
        enabled: true,
        condition: "tweet.text contains 'spam'",
        action: 'mark',
        defaultAction: 'mark',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    expect(compiled[0]!.screenNameSet).toEqual(new Set(['alice', 'bob']))
    expect(compiled[1]!.screenNameSet).toBeUndefined()
  })

  it('rule with only screenNames matches by username', () => {
    const rules: FilterRule[] = [
      {
        id: 'r1',
        platform: 'x',
        name: 'Users',
        enabled: true,
        screenNames: ['spammer', 'baduser'],
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    expect(matchCompiledRules(compiled, makeTweet({ username: 'spammer' }))?.id).toBe('r1')
    expect(matchCompiledRules(compiled, makeTweet({ username: 'gooduser' }))).toBeNull()
  })

  it('rule with only condition still works', () => {
    const rules: FilterRule[] = [
      {
        id: 'r1',
        platform: 'x',
        name: 'Keyword',
        enabled: true,
        condition: "tweet.text contains 'spam'",
        action: 'mark',
        defaultAction: 'mark',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    expect(matchCompiledRules(compiled, makeTweet({ text: 'this is spam' }))?.id).toBe('r1')
    expect(matchCompiledRules(compiled, makeTweet({ text: 'hello' }))).toBeNull()
  })

  it('rule with both screenNames and condition matches if either hits', () => {
    const rules: FilterRule[] = [
      {
        id: 'r1',
        platform: 'x',
        name: 'Both',
        enabled: true,
        screenNames: ['spammer'],
        condition: "tweet.text contains 'scam'",
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    // Matches by screenName
    expect(matchCompiledRules(compiled, makeTweet({ username: 'spammer', text: 'hello' }))?.id).toBe('r1')
    // Matches by condition
    expect(matchCompiledRules(compiled, makeTweet({ username: 'gooduser', text: 'this is a scam' }))?.id).toBe('r1')
    // Matches neither
    expect(matchCompiledRules(compiled, makeTweet({ username: 'gooduser', text: 'hello' }))).toBeNull()
  })

  it('case-insensitive screenName matching', () => {
    const rules: FilterRule[] = [
      {
        id: 'r1',
        platform: 'x',
        name: 'Users',
        enabled: true,
        screenNames: ['spammer'],
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    expect(matchCompiledRules(compiled, makeTweet({ username: 'Spammer' }))?.id).toBe('r1')
    expect(matchCompiledRules(compiled, makeTweet({ username: 'SPAMMER' }))?.id).toBe('r1')
  })

  it('skips disabled rules', () => {
    const rules: FilterRule[] = [
      {
        id: 'r1',
        platform: 'x',
        name: 'Disabled',
        enabled: false,
        screenNames: ['spammer'],
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    expect(matchCompiledRules(compiled, makeTweet({ username: 'spammer' }))).toBeNull()
  })

  it('empty screenNames array does not create a Set', () => {
    const rules: FilterRule[] = [
      {
        id: 'r1',
        platform: 'x',
        name: 'Empty',
        enabled: true,
        screenNames: [],
        condition: "tweet.text contains 'spam'",
        action: 'mark',
        defaultAction: 'mark',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    expect(compiled[0]!.screenNameSet).toBeUndefined()
  })

  it('actionOverride changes effective action and sort order', () => {
    const rules: FilterRule[] = [
      {
        id: 'r1',
        platform: 'x',
        name: 'Overridden to block',
        enabled: true,
        screenNames: ['spammer'],
        action: 'block',
        defaultAction: 'mark',
        actionOverride: 'block',
        stats: { matched: 0 },
      },
      {
        id: 'r2',
        platform: 'x',
        name: 'Default hide',
        enabled: true,
        condition: "tweet.text contains 'spam'",
        action: 'hide',
        defaultAction: 'hide',
        stats: { matched: 0 },
      },
    ]
    const compiled = compileRules(rules)
    // block has higher priority than hide, so r1 should be first
    expect(compiled[0]!.rule.id).toBe('r1')
    expect(compiled[0]!.rule.action).toBe('block')
    expect(compiled[1]!.rule.id).toBe('r2')
  })
})

// Unresolved community signal fields throw in the getter so whole-rule-ignore applies.
describe('community signal cache fields — unresolved semantics', () => {
  it('== on an unresolved field does not match', () => {
    expect(evaluateCondition('user.based_in == "Thailand"', makeTweet())).toBe(false)
  })

  it('!= on an unresolved field also does not match (not the opposite!)', () => {
    // Regression test for the exact footgun the design doc calls out: `==`/`!=` use
    // plain JS (in)equality with no null-awareness. If unresolved were ever represented
    // as `null` instead of throwing, this would evaluate `null !== "Thailand"` -> true,
    // i.e. every unresolved account would incorrectly match a `!=` rule — backwards from
    // the intended fail-safe default.
    expect(evaluateCondition('user.based_in != "Thailand"', makeTweet())).toBe(false)
  })

  it('negating an unresolved comparison does not flip it to a match', () => {
    expect(evaluateCondition('!(user.based_in == "Thailand")', makeTweet())).toBe(false)
  })

  it('matches once based_in is actually resolved', () => {
    expect(evaluateCondition('user.based_in == "Thailand"', makeTweet({ basedIn: 'Thailand' }))).toBe(true)
    expect(evaluateCondition('user.based_in == "Thailand"', makeTweet({ basedIn: 'Japan' }))).toBe(false)
  })

  it('&& short-circuit skips the throwing getter entirely when the left side is already false', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = evaluateCondition(
      'user.followers < 5 && user.based_in == "Thailand"',
      makeTweet({ followerCount: 100 }),
    )
    expect(result).toBe(false)
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('an unresolved field after a matching || clause does not prevent the match (right side never evaluated)', () => {
    expect(
      evaluateCondition('user.followers < 5 || user.based_in == "Thailand"', makeTweet({ followerCount: 1 })),
    ).toBe(true)
  })

  it('an unresolved field before a matching || clause still aborts the whole condition — author guidance is to not do this', () => {
    expect(
      evaluateCondition('user.based_in == "Thailand" || user.followers < 5', makeTweet({ followerCount: 1 })),
    ).toBe(false)
  })

  it('likely_proxy and connected_region follow the same throw-when-unresolved semantics', () => {
    expect(evaluateCondition('user.likely_proxy == true', makeTweet())).toBe(false)
    expect(evaluateCondition('user.likely_proxy == true', makeTweet({ likelyProxy: true }))).toBe(true)
    expect(evaluateCondition('user.connected_region == "Japan"', makeTweet())).toBe(false)
    expect(evaluateCondition('user.connected_region == "Japan"', makeTweet({ connectedRegion: 'Japan' }))).toBe(true)
  })

  // All four fields below share the same rule: undefined -> never resolved -> throw ->
  // whole rule doesn't match; null -> resolved successfully, this account genuinely has
  // no value here -> participates in ==/!= like any ordinary nullable field, no throw at
  // all. Confirmed against 35+ real accounts (political/diplomatic/major-org accounts
  // have no based_in; a "Web" connection source has no region) — see about-account.ts.
  it('user.based_in tolerates a legitimate null (e.g. accounts X withholds location for) without throwing', () => {
    expect(evaluateCondition('user.based_in == "Thailand"', makeTweet({ basedIn: null }))).toBe(false)
    expect(evaluateCondition('user.based_in != "Thailand"', makeTweet({ basedIn: null }))).toBe(true)
  })

  it('user.likely_proxy tolerates a legitimate null without throwing', () => {
    expect(evaluateCondition('user.likely_proxy == true', makeTweet({ likelyProxy: null }))).toBe(false)
    expect(evaluateCondition('user.likely_proxy != true', makeTweet({ likelyProxy: null }))).toBe(true)
  })

  it('user.connected_region tolerates a legitimate null (e.g. a bare "Web" source) without throwing', () => {
    expect(evaluateCondition('user.connected_region == "Japan"', makeTweet({ connectedRegion: null }))).toBe(false)
    expect(evaluateCondition('user.connected_region != "Japan"', makeTweet({ connectedRegion: null }))).toBe(true)
  })

  it('connected_platform: undefined still throws (unresolved), but null is a legitimate resolved value that does not', () => {
    // Never resolved at all — same as every other signal field, throws -> whole rule doesn't match.
    expect(evaluateCondition('user.connected_platform == "Android App"', makeTweet())).toBe(false)
    // Resolved, but the account's source string didn't match a known platform suffix —
    // null participates in == / != normally, exactly like an ordinary nullable field
    // (e.g. user.location), with no throw at all.
    expect(evaluateCondition('user.connected_platform == "Android App"', makeTweet({ connectedPlatform: null }))).toBe(
      false,
    )
    expect(evaluateCondition('user.connected_platform != "Android App"', makeTweet({ connectedPlatform: null }))).toBe(
      true,
    )
    expect(
      evaluateCondition('user.connected_platform == "Android App"', makeTweet({ connectedPlatform: 'Android App' })),
    ).toBe(true)
  })
})

describe('getRuleFields — debug rule-field view', () => {
  it('keys fields exactly as in the rule reference docs', () => {
    const tweet = makeTweet({
      isBlueVerified: true,
      isVerified: true,
      verifiedType: 'Government',
      followerCount: 100,
      followingCount: 20,
      accountCreatedAt: 'Wed Oct 24 11:43:21 +0000 2018',
      bio: 'hi there',
    })
    const fields = getRuleFields(tweet)
    expect(fields['user.blue_verified']).toBe(true)
    expect(fields['user.verified']).toBe(true)
    expect(fields['user.verified_type']).toBe('Government')
    expect(fields['user.followers']).toBe(100)
    expect(fields['user.following']).toBe(20)
    expect(fields['user.description']).toBe('hi there')
    expect(fields['user.screen_name']).toBe('testuser')
    expect(fields['tweet.id']).toBe('123')
    expect(fields['tweet.text']).toBe('Hello world')
    expect(fields['tweet.is_reply']).toBe(false)
  })

  it('normalizes missing values to null, matching rule semantics', () => {
    const fields = getRuleFields(makeTweet())
    expect(fields['user.verified_type']).toBeNull()
    expect(fields['user.followers']).toBeNull()
    expect(fields['tweet.lang']).toBeNull()
  })

  it('omits unresolved community signal fields (async hydration pending), keeps resolved null', () => {
    const fields = getRuleFields(makeTweet())
    // Never resolved — getter throws → key absent entirely, matching how the rule
    // engine skips such tweets (no fake value in the debug view).
    expect('user.based_in' in fields).toBe(false)
    expect('user.likely_proxy' in fields).toBe(false)
    // A resolved-but-empty signal is an explicit null, not absent.
    expect(getRuleFields(makeTweet({ basedIn: null }))['user.based_in']).toBeNull()
  })
})
