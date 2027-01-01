import { describe, expect, it } from 'vitest'
import { evaluateCondition, evaluateFeedItemCondition } from './engine'
import {
  allocateMutedWordsRuleId,
  appendMutedWordToCondition,
  findTargetMutedWordsRule,
  getMutedWordField,
  getMutedWordsRuleId,
  hasMutedWordInCondition,
  MAX_MUTED_WORD_LENGTH,
  normalizeMutedWord,
  removeMutedWordFromCondition,
} from './muted-words'
import type { FilterRule } from './types'
import type { TweetData } from '@/lib/extract/types'
import type { FeedItem } from '@/lib/sites/types'

function makeTweet(text: string): TweetData {
  return {
    tweetId: '1',
    userId: 'u1',
    username: 'alice',
    displayName: 'Alice',
    avatarUrl: null,
    isBlueVerified: false,
    isVerified: false,
    text,
    isReply: false,
    hasLinks: false,
    hasMedia: false,
    element: null as any,
  }
}

function makeFeedItem(title: string, text: string): Omit<FeedItem, 'element'> {
  return {
    platform: 'hackernews',
    id: '1001',
    kind: 'post',
    title,
    text,
    author: { handle: 'alice' },
  }
}

describe('normalizeMutedWord', () => {
  it('trims and collapses internal whitespace/newlines', () => {
    expect(normalizeMutedWord('  hello \n\t  world  ')).toEqual({ ok: true, word: 'hello world' })
  })

  it('rejects empty or whitespace-only selections', () => {
    expect(normalizeMutedWord('')).toEqual({ ok: false, reason: 'empty' })
    expect(normalizeMutedWord('   \n\t  ')).toEqual({ ok: false, reason: 'empty' })
  })

  it('enforces max length after normalization', () => {
    const okWord = 'a'.repeat(MAX_MUTED_WORD_LENGTH)
    expect(normalizeMutedWord(`  ${okWord}  `)).toEqual({ ok: true, word: okWord })
    expect(normalizeMutedWord('a'.repeat(MAX_MUTED_WORD_LENGTH + 1))).toEqual({ ok: false, reason: 'too_long' })
  })
})

describe('platform helpers & rule lookup', () => {
  it('uses tweet.text for X and item.text for all other platforms', () => {
    expect(getMutedWordField('x')).toBe('tweet.text')
    expect(getMutedWordField('hackernews')).toBe('item.text')
    expect(getMutedWordField('reddit')).toBe('item.text')
    expect(getMutedWordField('youtube')).toBe('item.text')
    expect(getMutedWordField('bluesky')).toBe('item.text')
    expect(getMutedWordField('threads')).toBe('item.text')
    expect(getMutedWordField('linkedin')).toBe('item.text')
    expect(getMutedWordField('substack')).toBe('item.text')
  })

  it('skips published/subscribed canonical rule and falls back to local prefix rule', () => {
    const published: FilterRule = {
      id: getMutedWordsRuleId('x'),
      platform: 'x',
      name: 'Muted Words',
      enabled: true,
      action: 'mark',
      defaultAction: 'mark',
      stats: { matched: 0 },
      source: { type: 'published', remoteId: 'r1' },
    }
    expect(findTargetMutedWordsRule([published], 'x')).toBeUndefined()

    const fallbackId = allocateMutedWordsRuleId([published], 'x')
    expect(fallbackId.startsWith('muted-words:x:')).toBe(true)

    const fallbackRule: FilterRule = {
      ...published,
      id: fallbackId,
      source: { type: 'local' },
    }
    expect(findTargetMutedWordsRule([published, fallbackRule], 'x')?.id).toBe(fallbackId)
  })
})

describe('appendMutedWordToCondition', () => {
  it('builds initial expression for X and non-X platforms', () => {
    expect(appendMutedWordToCondition(undefined, 'tweet.text', 'crypto')).toEqual({
      ok: true,
      condition: 'tweet.text contains "crypto"',
      added: true,
    })
    expect(appendMutedWordToCondition('', 'item.text', 'Show HN')).toEqual({
      ok: true,
      condition: 'item.text contains "Show HN"',
      added: true,
    })
  })

  it('appends new words with top-level || formatting and deduplicates case-insensitively', () => {
    const first = appendMutedWordToCondition(undefined, 'tweet.text', 'Crypto')
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const dup = appendMutedWordToCondition(first.condition, 'tweet.text', 'crypto')
    expect(dup).toEqual({ ok: true, condition: first.condition, added: false })

    const second = appendMutedWordToCondition(first.condition, 'tweet.text', 'airdrop')
    expect(second).toEqual({
      ok: true,
      condition: 'tweet.text contains "Crypto"\n|| tweet.text contains "airdrop"',
      added: true,
    })
  })

  it('deduplicates emoji variation selectors consistently with evaluator', () => {
    const first = appendMutedWordToCondition(undefined, 'tweet.text', '❤️')
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const dup = appendMutedWordToCondition(first.condition, 'tweet.text', '❤')
    expect(dup).toEqual({ ok: true, condition: first.condition, added: false })
  })

  it('safely escapes double quotes, single quotes, backslashes, and CJK text and evaluates accurately', () => {
    const trickyWords = [`don't`, `say "hi"`, `path\\to\\file`, `trailing\\`, `quote\\"combo`, '币圈空投']
    let condition: string | undefined
    for (const word of trickyWords) {
      const res = appendMutedWordToCondition(condition, 'tweet.text', word)
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.added).toBe(true)
      condition = res.condition
    }
    expect(condition).toBeDefined()

    for (const word of trickyWords) {
      expect(evaluateCondition(condition!, makeTweet(`Prefix ${word} suffix`))).toBe(true)
    }
    expect(evaluateCondition(condition!, makeTweet('completely unrelated tweet'))).toBe(false)
  })

  it('matches both title and body on non-X platforms via item.text', () => {
    const res = appendMutedWordToCondition(undefined, 'item.text', 'Revolutionary AGI')
    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(evaluateFeedItemCondition(res.condition, makeFeedItem('Breaking: Revolutionary AGI Model', ''))).toBe(true)
    expect(evaluateFeedItemCondition(res.condition, makeFeedItem('SQLite 3.50 Release', 'No buzzwords here'))).toBe(
      false,
    )
  })

  it('preserves user-customized complex conditions with && precedence intact', () => {
    const custom = 'user.followers < 50 && tweet.text contains "giveaway"'
    const res = appendMutedWordToCondition(custom, 'tweet.text', 'airdrop')
    expect(res).toEqual({
      ok: true,
      condition: 'user.followers < 50 && tweet.text contains "giveaway"\n|| tweet.text contains "airdrop"',
      added: true,
    })
    if (!res.ok) return
    // User with 1000 followers tweeting "giveaway" should still NOT match, while "airdrop" DOES match
    const tweetGiveaway = { ...makeTweet('big giveaway'), followerCount: 1000 }
    const tweetAirdrop = { ...makeTweet('new airdrop'), followerCount: 1000 }
    expect(evaluateCondition(res.condition, tweetGiveaway)).toBe(false)
    expect(evaluateCondition(res.condition, tweetAirdrop)).toBe(true)
  })

  it('returns invalid_existing_condition without corrupting broken syntax', () => {
    const res = appendMutedWordToCondition('tweet.text contains "unterminated', 'tweet.text', 'spam')
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.reason).toBe('invalid_existing_condition')
    }
  })
})

describe('removeMutedWordFromCondition', () => {
  it('removes a single word and returns undefined when condition becomes empty', () => {
    const res = removeMutedWordFromCondition('tweet.text contains "spam"', 'tweet.text', 'SPAM')
    expect(res).toEqual({ ok: true, condition: undefined, removed: true })
  })

  it('removes only the target word from a multi-word rule', () => {
    const cond = 'tweet.text contains "spam"\n|| tweet.text contains "crypto"\n|| tweet.text contains "airdrop"'
    const res = removeMutedWordFromCondition(cond, 'tweet.text', 'crypto')
    expect(res).toEqual({
      ok: true,
      condition: 'tweet.text contains "spam"\n|| tweet.text contains "airdrop"',
      removed: true,
    })
  })

  it('keeps custom non-matching branches intact when removing a muted word', () => {
    const cond = 'user.followers < 10 && tweet.text contains "spam"\n|| tweet.text contains "airdrop"'
    const res = removeMutedWordFromCondition(cond, 'tweet.text', 'airdrop')
    expect(res).toEqual({
      ok: true,
      condition: 'user.followers < 10 && tweet.text contains "spam"',
      removed: true,
    })
  })

  it('reports removed: false when word is absent', () => {
    const cond = 'tweet.text contains "spam"'
    expect(removeMutedWordFromCondition(cond, 'tweet.text', 'other')).toEqual({
      ok: true,
      condition: cond,
      removed: false,
    })
  })
})

describe('hasMutedWordInCondition', () => {
  it('matches top-level contains branches case-insensitively and ignores nested && branches', () => {
    const cond = 'user.followers < 10 && tweet.text contains "nested"\n|| tweet.text contains "Crypto"'
    expect(hasMutedWordInCondition(cond, 'tweet.text', 'crypto')).toBe(true)
    expect(hasMutedWordInCondition(cond, 'tweet.text', 'nested')).toBe(false)
    expect(hasMutedWordInCondition(cond, 'item.text', 'crypto')).toBe(false)
    expect(hasMutedWordInCondition(undefined, 'tweet.text', 'crypto')).toBe(false)
    expect(hasMutedWordInCondition('invalid &&', 'tweet.text', 'crypto')).toBe(false)
  })
})
