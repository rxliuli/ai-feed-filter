import { describe, it, expect } from 'vitest'
import { normalizeLegacySnapshot } from './legacy-migration'
import type { LegacyIdbSnapshot } from './legacy-reader'

describe('normalizeLegacySnapshot', () => {
  it('preserves a full v6 snapshot accurately without mutating input', () => {
    const snapshot: LegacyIdbSnapshot = {
      rules: [
        {
          id: 'rule-1',
          name: 'Spam Crypto',
          description: 'Blocks crypto spam',
          condition: 'tweet.text contains "airdrop"',
          action: 'hide',
          screenNames: ['spammer1', 'spammer2'],
          source: {
            type: 'subscribed',
            remoteId: 'remote-1',
            updatedAt: '2026-07-01T00:00:00Z',
            authorScreenName: 'alice',
          },
        },
        {
          id: 'rule-2',
          name: 'Mark Bots',
          condition: 'user.followers < 10',
          action: 'mark',
          source: { type: 'local' },
        },
      ],
      kv: [
        { key: 'migrated-v2', value: true },
        { key: 'migrated-v3', value: true },
        { key: 'migrated-v4', value: true },
        { key: 'migrated-v5', value: true },
        { key: 'migrated-v6', value: true },
        {
          key: 'rule-configs',
          value: {
            'rule-1': { enabled: true, actionOverride: 'block' },
            'rule-2': { enabled: false },
          },
        },
        { key: 'rule-stats', value: { 'rule-1': { matched: 42 } } },
        {
          key: 'stats',
          value: { totalScanned: 1000, totalMarked: 10, totalHidden: 30, totalBlocked: 5 },
        },
        { key: 'lastSyncAt', value: 1700000000000 },
        { key: 'observer-id', value: 'obs-uuid-123' },
        { key: 'signal-consent-acknowledged', value: true },
        { key: 'twitter-about-account-rate-limit', value: { remaining: 25, resetAt: 1700001000000 } },
      ],
      blockLogs: [
        {
          id: 'u1-1',
          username: 'spammer1',
          userId: 'u1',
          displayName: 'Spammer',
          ruleName: 'Spam Crypto',
          ruleId: 'rule-1',
          tweetId: 't1',
          createdAt: '2026-07-01T12:00:00Z',
        },
      ],
      signalCache: [
        {
          accountId: 'acc-1',
          state: 'confirmed',
          signal: {
            basedIn: 'Japan',
            basedInGranularity: 'country',
            connectedRegion: null,
            connectedPlatform: 'iOS App',
            likelyProxy: false,
          },
          cachedAt: 1700000000000,
        },
      ],
    }

    const result = normalizeLegacySnapshot(snapshot)

    expect(result.rules).toHaveLength(2)
    expect(result.rules[0]!.screenNames).toEqual(['spammer1', 'spammer2'])
    expect(result.rules[0]!.source?.remoteId).toBe('remote-1')
    expect(result.ruleConfigs).toEqual({
      'rule-1': { enabled: true, actionOverride: 'block' },
      'rule-2': { enabled: false },
    })
    expect(result.ruleStats).toEqual({ 'rule-1': { matched: 42 } })
    expect(result.stats).toEqual({ totalScanned: 1000, totalMarked: 10, totalHidden: 30, totalBlocked: 5 })
    expect(result.blockLogs).toHaveLength(1)
    expect(result.signalCache).toHaveLength(1)
    expect(result.lastSyncAt).toBe(1700000000000)
    expect(result.observerId).toBe('obs-uuid-123')
    expect(result.signalConsentAcknowledged).toBe(true)
    expect(result.twitterRateLimit).toEqual({ remaining: 25, resetAt: 1700001000000 })
  })

  it('normalizes legacy v1 snapshot (monolithic rules, preset-*, default action, in_list) cleanly', () => {
    const snapshot: LegacyIdbSnapshot = {
      rules: [
        {
          id: 'preset-spam',
          name: 'Old Preset',
          enabled: true,
          action: 'hide',
          condition: 'user.followers < 5',
          stats: { matched: 12 },
        },
        {
          id: 'custom-1',
          name: 'My Legacy Rule',
          enabled: false,
          action: 'default',
          condition: 'in_list("old-list")',
          stats: { matched: 7 },
        },
        {
          id: 'custom-2',
          name: 'My Active Rule',
          enabled: true,
          action: 'hide',
          condition: 'tweet.text contains "promo"',
          stats: { matched: 3 },
        },
      ],
      kv: [{ key: 'settings', value: { defaultAction: 'block' } }],
      blockLogs: [],
      signalCache: [],
    }

    const result = normalizeLegacySnapshot(snapshot)

    // preset-* dropped in v2
    expect(result.rules.map((r) => r.id)).toEqual(['custom-1', 'custom-2'])
    // default action resolved to 'block' from settings in v4, moved to CustomRule.action in v6
    expect(result.rules[0]!.action).toBe('block')
    // orphaned in_list() stripped in v5
    expect(result.rules[0]!.condition).toBeUndefined()
    expect(result.rules[1]!.action).toBe('hide')
    expect(result.rules[1]!.condition).toBe('tweet.text contains "promo"')
    // RuleConfig only retains enabled (no legacy action field)
    expect(result.ruleConfigs['custom-1']).toEqual({ enabled: false })
    expect(result.ruleConfigs['custom-2']).toEqual({ enabled: true })
    expect(result.ruleStats['custom-1']).toEqual({ matched: 7 })
    expect(result.ruleStats['custom-2']).toEqual({ matched: 3 })
  })
})
