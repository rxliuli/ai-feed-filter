import { describe, it, expect } from 'vitest'
import { encodeScreenNameIndex, ScreenNameHashSet } from './screen-name-index'
import { compileRules, matchCompiledRules } from './engine'
import type { TweetData } from '@/lib/extract/types'
import type { FilterRule } from './types'

function makeTweet(username: string): TweetData {
  return {
    element: null as any,
    tweetId: '1',
    userId: 'u1',
    username,
    displayName: username,
    avatarUrl: '',
    isBlueVerified: false,
    isVerified: false,
    text: 'hello',
    isReply: false,
    hasLinks: false,
    hasMedia: false,
  }
}

describe('ScreenNameHashSet (compact 64-bit sorted hash index)', () => {
  it('encodes, decodes, deduplicates, and matches case-insensitively', () => {
    const encoded = encodeScreenNameIndex(['Alice', 'bob', 'ALICE', 'charlie_123', ''])
    const set = new ScreenNameHashSet(encoded)

    expect(set.size).toBe(3)
    expect(set.has('alice')).toBe(true)
    expect(set.has('bob')).toBe(true)
    expect(set.has('charlie_123')).toBe(true)
    expect(set.has('dave')).toBe(false)
    expect(set.has('')).toBe(false)
  })

  it('handles 253,535 screen names accurately with zero misses and zero false positives across 5,000 probes', () => {
    const N = 253_535
    const names = Array.from({ length: N }, (_, i) => `cyber_${i}`)
    const encoded = encodeScreenNameIndex(names)
    const set = new ScreenNameHashSet(encoded)

    expect(set.size).toBe(N)
    // Sampled member probes across full range
    for (let i = 0; i < N; i += 257) {
      expect(set.has(`cyber_${i}`)).toBe(true)
    }
    expect(set.has('cyber_0')).toBe(true)
    expect(set.has('cyber_123456')).toBe(true)
    expect(set.has(`cyber_${N - 1}`)).toBe(true)

    // Non-member probes
    let falsePositives = 0
    for (let i = 0; i < 5_000; i++) {
      if (set.has(`clean_user_${i}`)) falsePositives++
    }
    expect(falsePositives).toBe(0)
  })

  it('integrates with compileRules and matchCompiledRules synchronously', () => {
    const encoded = encodeScreenNameIndex(['spam_bot_1', 'spam_bot_2', 'cyber_123456'])
    const rules: FilterRule[] = [
      {
        id: 'large-rule',
        platform: 'x',
        name: 'Large List',
        enabled: true,
        action: 'hide',
        defaultAction: 'hide',
        screenNameCount: 253_535,
        screenNameIndex: encoded,
        stats: { matched: 0 },
      },
    ]

    const compiled = compileRules(rules)
    expect(matchCompiledRules(compiled, makeTweet('CYBER_123456'))?.id).toBe('large-rule')
    expect(matchCompiledRules(compiled, makeTweet('legit_user'))).toBeNull()
  })
})
