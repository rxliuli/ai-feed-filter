import { describe, it, expect, beforeEach } from 'vitest'
import {
  getDB,
  migrateRuleStorage,
  getMergedRules,
  getActiveRulesForContentScript,
  addCustomRule,
  incrementSiteStats,
  getStats,
  getPlatformStats,
  resetAllStats,
} from './db'

describe('DB migration v8 (platform) and multi-platform stats', () => {
  beforeEach(async () => {
    const db = await getDB()
    await db.clear('rules')
    await db.clear('kv')
    await db.clear('rule-screen-names')
  })

  it('backfills platform="x" on legacy rules without platform during migrateRuleStorage', async () => {
    const db = await getDB()
    // Seed a pre-v8 legacy rule lacking `platform`
    await db.put('rules', {
      id: 'legacy-1',
      name: 'Old Twitter Rule',
      condition: "tweet.text contains 'spam'",
      action: 'mark',
    })
    // Mark v2..v7 done so only v8 runs
    for (const k of ['migrated-v2', 'migrated-v3', 'migrated-v4', 'migrated-v5', 'migrated-v6', 'migrated-v7']) {
      await db.put('kv', true, k)
    }

    await migrateRuleStorage()

    const rules = await getMergedRules()
    expect(rules).toHaveLength(1)
    expect(rules[0]!.platform).toBe('x')

    // Stored record itself is migrated in IDB
    const stored = await db.get('rules', 'legacy-1')
    expect(stored.platform).toBe('x')
  })

  it('filters active rules by platform in getActiveRulesForContentScript', async () => {
    await addCustomRule(
      { id: 'r-x', platform: 'x', name: 'X rule', condition: "tweet.text contains 'a'", action: 'mark' },
      { enabled: true },
    )
    await addCustomRule(
      { id: 'r-hn', platform: 'hackernews', name: 'HN rule', condition: "post.title contains 'a'", action: 'hide' },
      { enabled: true },
    )
    await addCustomRule(
      { id: 'r-rd', platform: 'reddit', name: 'Reddit rule', condition: "post.title contains 'a'", action: 'mark' },
      { enabled: true },
    )

    const hnRules = await getActiveRulesForContentScript('hackernews')
    expect(hnRules.map((r) => r.id)).toEqual(['r-hn'])

    const xRules = await getActiveRulesForContentScript('x')
    expect(xRules.map((r) => r.id)).toEqual(['r-x'])
  })

  it('atomically increments global and per-platform stats', async () => {
    await resetAllStats()
    await incrementSiteStats('hackernews', { scanned: 10, marked: 2, hidden: 1 }, { 'r-hn': 3 })
    await incrementSiteStats('reddit', { scanned: 20, marked: 4 }, {})

    const total = await getStats()
    expect(total).toEqual({ totalScanned: 30, totalMarked: 6, totalHidden: 1, totalBlocked: 0 })

    const byPlatform = await getPlatformStats()
    expect(byPlatform.hackernews).toEqual({ totalScanned: 10, totalMarked: 2, totalHidden: 1, totalBlocked: 0 })
    expect(byPlatform.reddit).toEqual({ totalScanned: 20, totalMarked: 4, totalHidden: 0, totalBlocked: 0 })
  })
})
