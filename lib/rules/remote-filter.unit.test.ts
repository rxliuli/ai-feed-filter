import { describe, it, expect } from 'vitest'
import type { RemoteRule } from '@/lib/api/filter-server'
import { filterRecommendedRules, filterRemoteRulesByPlatform, resolveRemotePlatform } from './remote-filter'

function makeRemote(overrides: Partial<RemoteRule> & { id: string }): RemoteRule {
  return {
    authorId: 'u1',
    name: `Rule ${overrides.id}`,
    action: 'hide',
    screenNameCount: 0,
    subscriberCount: 10,
    authorScreenName: 'rxliuli',
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    ...overrides,
  }
}

describe('resolveRemotePlatform', () => {
  it('returns valid platform as-is', () => {
    expect(resolveRemotePlatform('reddit')).toBe('reddit')
    expect(resolveRemotePlatform('hackernews')).toBe('hackernews')
    expect(resolveRemotePlatform('x')).toBe('x')
  })

  it('falls back to x when platform is missing or unknown', () => {
    expect(resolveRemotePlatform(undefined)).toBe('x')
    expect(resolveRemotePlatform('unknown-site' as any)).toBe('x')
  })
})

describe('filterRecommendedRules', () => {
  const recX = makeRemote({ id: 'r-x', platform: 'x' })
  const recLegacy = makeRemote({ id: 'r-legacy' }) // no platform -> x
  const recReddit = makeRemote({ id: 'r-reddit', platform: 'reddit' })
  const recHn = makeRemote({ id: 'r-hn', platform: 'hackernews' })
  const all = [recX, recLegacy, recReddit, recHn]

  it('returns all non-subscribed rules when platformFilter is all', () => {
    const localIds = new Set(['r-x'])
    const result = filterRecommendedRules(all, localIds, 'all')
    expect(result.map((r) => r.id)).toEqual(['r-legacy', 'r-reddit', 'r-hn'])
  })

  it('filters recommended rules by selected platform (treating missing platform as x)', () => {
    const empty = new Set<string>()
    expect(filterRecommendedRules(all, empty, 'x').map((r) => r.id)).toEqual(['r-x', 'r-legacy'])
    expect(filterRecommendedRules(all, empty, 'reddit').map((r) => r.id)).toEqual(['r-reddit'])
    expect(filterRecommendedRules(all, empty, 'youtube')).toEqual([])
  })
})

describe('filterRemoteRulesByPlatform', () => {
  const rules = [
    makeRemote({ id: '1', platform: 'x' }),
    makeRemote({ id: '2' }),
    makeRemote({ id: '3', platform: 'reddit' }),
  ]

  it('returns all rules when platformFilter is all', () => {
    expect(filterRemoteRulesByPlatform(rules, 'all').map((r) => r.id)).toEqual(['1', '2', '3'])
  })

  it('filters by platform when a specific site is selected', () => {
    expect(filterRemoteRulesByPlatform(rules, 'x').map((r) => r.id)).toEqual(['1', '2'])
    expect(filterRemoteRulesByPlatform(rules, 'reddit').map((r) => r.id)).toEqual(['3'])
    expect(filterRemoteRulesByPlatform(rules, 'bluesky')).toEqual([])
  })
})
