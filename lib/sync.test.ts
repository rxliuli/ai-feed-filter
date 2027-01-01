import { describe, it, expect, beforeEach } from 'vitest'
import {
  addCustomRule,
  addSubscribedRule,
  getDB,
  getMergedRules,
  getRuleScreenNames,
  migrateRuleStorage,
  saveRuleStatsMap,
} from './db'
import { demotePublishedRulesOnLogout, importPublishedRulesOnLogin } from './sync'
import type { RemoteRule } from './api/filter-server'

async function resetDb() {
  await migrateRuleStorage()
  const db = await getDB()
  const storeNames = Array.from(db.objectStoreNames)
  const tx = db.transaction(storeNames, 'readwrite')
  await Promise.all(storeNames.map((s) => tx.objectStore(s).clear()))
  await tx.done
  await migrateRuleStorage()
}

beforeEach(async () => {
  await resetDb()
})

describe('importPublishedRulesOnLogin', () => {
  it('promotes an already-subscribed rule owned by the newly logged-in user to published (repro)', async () => {
    // 1. User subscribes to their own shared rule while logged out
    await addSubscribedRule(
      {
        id: 'local-blue-id',
        platform: 'x',
        name: 'Blue User',
        condition: 'user.blue_verified == true',
        action: 'hide',
        source: {
          type: 'subscribed',
          remoteId: 'remote-blue',
          updatedAt: '2026-10-01T00:00:00Z',
          authorScreenName: 'rxliuli',
        },
      },
      { enabled: false },
    )
    await saveRuleStatsMap({ 'local-blue-id': { matched: 12 } })

    const remoteBlue: RemoteRule = {
      id: 'remote-blue',
      authorId: 'user-1',
      name: 'Blue User',
      action: 'hide',
      condition: 'user.blue_verified == true',
      screenNameCount: 0,
      subscriberCount: 10,
      authorScreenName: 'rxliuli',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-10-02T00:00:00Z',
    }
    const remoteOther: RemoteRule = {
      id: 'remote-other',
      authorId: 'user-1',
      name: 'Spam List',
      action: 'block',
      screenNameCount: 2,
      subscriberCount: 5,
      authorScreenName: 'rxliuli',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-10-03T00:00:00Z',
    }

    // 2. User logs in to the owning account -> auto-sync runs
    const result = await importPublishedRulesOnLogin({
      getMyRules: async () => [remoteBlue, remoteOther],
      getRuleDetail: async (id) => (id === 'remote-blue' ? remoteBlue : remoteOther),
      getRuleScreenNames: async (id) => (id === 'remote-other' ? ['spam1', 'spam2'] : []),
    })

    expect(result).toEqual({ imported: 1, promoted: 1, demoted: 0 })

    const rules = await getMergedRules()
    expect(rules).toHaveLength(2)

    // 3. Previously-subscribed rule must now be editable ('published') with stats & enabled preserved
    const blue = rules.find((r) => r.id === 'local-blue-id')!
    expect(blue.source?.type).toBe('published')
    expect(blue.source?.remoteId).toBe('remote-blue')
    expect(blue.source?.authorScreenName).toBe('rxliuli')
    expect(blue.enabled).toBe(false)
    expect(blue.stats.matched).toBe(12)

    // 4. Newly imported published rule has its chunked screen names
    const other = rules.find((r) => r.source?.remoteId === 'remote-other')!
    expect(other.source?.type).toBe('published')
    expect(other.screenNameCount).toBe(2)
    expect(await getRuleScreenNames(other.id)).toEqual(['spam1', 'spam2'])
  })

  it('demotes published rules to subscribed on logout and re-promotes on re-login without losing state', async () => {
    await addCustomRule(
      {
        id: 'local-only',
        platform: 'x',
        name: 'Local Only',
        condition: 'user.followers < 5',
        action: 'mark',
        source: { type: 'local' },
      },
      { enabled: true },
    )
    await addSubscribedRule(
      {
        id: 'pub-rule',
        platform: 'x',
        name: 'Spam Reply Bot',
        condition: 'tweet.is_reply == true',
        action: 'block',
        screenNames: ['bot1', 'bot2'],
        source: {
          type: 'published',
          remoteId: 'remote-spam',
          updatedAt: '2026-10-01T00:00:00Z',
          authorScreenName: 'moeruri',
        },
      },
      { enabled: false },
    )
    await saveRuleStatsMap({ 'pub-rule': { matched: 42 } })

    // 1. User signs out -> published rules demote to subscribed; local rules untouched
    const demoted = await demotePublishedRulesOnLogout()
    expect(demoted).toBe(1)
    expect(await demotePublishedRulesOnLogout()).toBe(0) // idempotent

    const afterLogout = await getMergedRules()
    expect(afterLogout.find((r) => r.id === 'local-only')!.source?.type).toBe('local')

    const demotedRule = afterLogout.find((r) => r.id === 'pub-rule')!
    expect(demotedRule.source?.type).toBe('subscribed')
    expect(demotedRule.source?.remoteId).toBe('remote-spam')
    expect(demotedRule.source?.authorScreenName).toBe('moeruri')
    expect(demotedRule.enabled).toBe(false)
    expect(demotedRule.stats.matched).toBe(42)
    expect(await getRuleScreenNames('pub-rule')).toEqual(['bot1', 'bot2'])

    // 2. User signs back into the owning account -> seamlessly re-promoted to published
    const remoteSpam: RemoteRule = {
      id: 'remote-spam',
      authorId: 'user-moeruri',
      name: 'Spam Reply Bot',
      action: 'block',
      condition: 'tweet.is_reply == true',
      screenNameCount: 2,
      subscriberCount: 3,
      authorScreenName: 'moeruri',
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-10-02T00:00:00Z',
    }
    const relogin = await importPublishedRulesOnLogin({
      getMyRules: async () => [remoteSpam],
      getRuleDetail: async () => remoteSpam,
      getRuleScreenNames: async () => ['bot1', 'bot2'],
    })
    expect(relogin).toEqual({ imported: 0, promoted: 1, demoted: 0 })

    const rePromoted = (await getMergedRules()).find((r) => r.id === 'pub-rule')!
    expect(rePromoted.source?.type).toBe('published')
    expect(rePromoted.enabled).toBe(false)
    expect(rePromoted.stats.matched).toBe(42)
  })

  it('demotes stale published rules from another account when logging into a different account', async () => {
    await addSubscribedRule(
      {
        id: 'old-account-pub',
        platform: 'x',
        name: 'Old Account Rule',
        condition: 'user.blue_verified == true',
        action: 'hide',
        source: {
          type: 'published',
          remoteId: 'remote-old',
          updatedAt: '2026-10-01T00:00:00Z',
          authorScreenName: 'moeruri',
        },
      },
      { enabled: true },
    )

    const result = await importPublishedRulesOnLogin({
      getMyRules: async () => [],
      getRuleDetail: async () => {
        throw new Error('should not be called')
      },
      getRuleScreenNames: async () => [],
    })

    expect(result).toEqual({ imported: 0, promoted: 0, demoted: 1 })
    const rules = await getMergedRules()
    expect(rules[0]!.source?.type).toBe('subscribed')
  })

  it('preserves non-x platform when importing published rules on login', async () => {
    const remoteReddit: RemoteRule = {
      id: 'remote-reddit',
      authorId: 'user-1',
      platform: 'reddit',
      name: 'Reddit Crypto Filter',
      action: 'hide',
      condition: "post.subreddit == 'cryptocurrency'",
      screenNameCount: 0,
      subscriberCount: 3,
      authorScreenName: 'rxliuli',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-02T00:00:00Z',
    }
    const remoteLegacy: RemoteRule = {
      id: 'remote-legacy',
      authorId: 'user-1',
      name: 'Legacy X Rule',
      action: 'mark',
      condition: 'user.followers < 5',
      screenNameCount: 0,
      subscriberCount: 1,
      authorScreenName: 'rxliuli',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-02T00:00:00Z',
    }

    let screenNamesCalls = 0
    const result = await importPublishedRulesOnLogin({
      getMyRules: async () => [remoteReddit, remoteLegacy],
      getRuleDetail: async (id) => (id === 'remote-reddit' ? remoteReddit : remoteLegacy),
      getRuleScreenNames: async () => {
        screenNamesCalls++
        return []
      },
    })

    expect(result).toEqual({ imported: 2, promoted: 0, demoted: 0 })
    expect(screenNamesCalls).toBe(0)
    const rules = await getMergedRules()
    const redditRule = rules.find((r) => r.source?.remoteId === 'remote-reddit')!
    const legacyRule = rules.find((r) => r.source?.remoteId === 'remote-legacy')!
    expect(redditRule.platform).toBe('reddit')
    expect(legacyRule.platform).toBe('x')
  })
})
