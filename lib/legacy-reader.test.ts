import { describe, it, expect, afterEach } from 'vitest'
import { openDB, deleteDB } from 'idb'
import { readLegacyIdbSnapshot } from './legacy-reader'
import { mergeLegacyDataIntoExtensionDb, normalizeLegacySnapshot } from './legacy-migration'
import {
  DB_NAME,
  getBlockLogs,
  getDB,
  getMergedRules,
  getObserverId,
  getRuleScreenNames,
  getSignalCacheEntry,
  getSignalConsentAcknowledged,
  getStats,
  getTwitterRateLimitState,
  addCustomRule,
  migrateRuleStorage,
} from './db'

const TEST_LEGACY_DB = 'twitter-filter-legacy-test'

afterEach(async () => {
  await deleteDB(TEST_LEGACY_DB).catch(() => {})
})

describe('readLegacyIdbSnapshot (strictly read-only)', () => {
  it('returns null and does NOT create a database if none exists', async () => {
    const snapshot = await readLegacyIdbSnapshot(TEST_LEGACY_DB)
    expect(snapshot).toBeNull()

    const dbs = await indexedDB.databases()
    expect(dbs.some((d) => d.name === TEST_LEGACY_DB)).toBe(false)
  })

  it('reads all 4 stores without modifying version, schema, or any records', async () => {
    const legacy = await openDB(TEST_LEGACY_DB, 4, {
      upgrade(db) {
        db.createObjectStore('rules', { keyPath: 'id' })
        db.createObjectStore('kv')
        const logs = db.createObjectStore('block-logs', { keyPath: 'id' })
        logs.createIndex('createdAt', 'createdAt')
        db.createObjectStore('signal-cache', { keyPath: 'accountId' })
      },
    })
    await legacy.put('rules', {
      id: 'r1',
      name: 'Rule One',
      action: 'hide',
      condition: 'user.followers < 5',
      screenNames: ['alice', 'bob'],
    })
    await legacy.put('kv', { r1: { enabled: true } }, 'rule-configs')
    await legacy.put('kv', { r1: { matched: 15 } }, 'rule-stats')
    await legacy.put('kv', { totalScanned: 500, totalMarked: 2, totalHidden: 15, totalBlocked: 1 }, 'stats')
    await legacy.put('kv', true, 'migrated-v2')
    await legacy.put('kv', true, 'migrated-v3')
    await legacy.put('kv', true, 'migrated-v4')
    await legacy.put('kv', true, 'migrated-v5')
    await legacy.put('kv', true, 'migrated-v6')
    await legacy.put('kv', 'obs-1', 'observer-id')
    await legacy.put('kv', true, 'signal-consent-acknowledged')
    await legacy.put('block-logs', {
      id: 'b1',
      username: 'spammer',
      userId: 'u99',
      displayName: 'Spam',
      ruleName: 'Rule One',
      ruleId: 'r1',
      tweetId: 't1',
      createdAt: '2026-07-01T00:00:00Z',
    })
    await legacy.put('signal-cache', {
      accountId: 'acc-9',
      state: 'confirmed',
      signal: {
        basedIn: 'US',
        basedInGranularity: 'country',
        connectedRegion: null,
        connectedPlatform: 'Web',
        likelyProxy: false,
      },
      cachedAt: Date.now(),
    })
    legacy.close()

    const snapshot = await readLegacyIdbSnapshot(TEST_LEGACY_DB)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.rules).toHaveLength(1)
    expect(snapshot!.rules[0].id).toBe('r1')
    expect(snapshot!.blockLogs).toHaveLength(1)
    expect(snapshot!.signalCache).toHaveLength(1)
    expect(snapshot!.kv.find((k) => k.key === 'observer-id')?.value).toBe('obs-1')

    // Verify original legacy DB is completely untouched
    const verify = await openDB(TEST_LEGACY_DB)
    expect(verify.version).toBe(4)
    expect(await verify.getAll('rules')).toHaveLength(1)
    expect(await verify.get('kv', 'observer-id')).toBe('obs-1')
    verify.close()
  })

  it('reads older v1 DB (only rules + kv) without upgrading its version', async () => {
    const legacy = await openDB(TEST_LEGACY_DB, 1, {
      upgrade(db) {
        db.createObjectStore('rules', { keyPath: 'id' })
        db.createObjectStore('kv')
      },
    })
    await legacy.put('rules', {
      id: 'old-1',
      name: 'Old Rule',
      enabled: true,
      action: 'mark',
      condition: 'user.followers < 10',
    })
    legacy.close()

    const snapshot = await readLegacyIdbSnapshot(TEST_LEGACY_DB)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.rules).toHaveLength(1)
    expect(snapshot!.blockLogs).toEqual([])
    expect(snapshot!.signalCache).toEqual([])

    const verify = await openDB(TEST_LEGACY_DB)
    expect(verify.version).toBe(1)
    expect(Array.from(verify.objectStoreNames).sort()).toEqual(['kv', 'rules'])
    verify.close()
  })
})

describe('mergeLegacyDataIntoExtensionDb', () => {
  it('merges full legacy snapshot into extension DB idempotently without overwriting newer rules', async () => {
    // Clear extension DB for clean test state
    await migrateRuleStorage()
    const db = await getDB()
    const clearTx = db.transaction(['rules', 'kv', 'block-logs', 'signal-cache', 'rule-screen-names'], 'readwrite')
    await Promise.all([
      clearTx.objectStore('rules').clear(),
      clearTx.objectStore('kv').clear(),
      clearTx.objectStore('block-logs').clear(),
      clearTx.objectStore('signal-cache').clear(),
      clearTx.objectStore('rule-screen-names').clear(),
    ])
    await clearTx.done
    await migrateRuleStorage()

    // Simulate a user who opened Options first and created a newer version of r-conflict
    await addCustomRule(
      { id: 'r-conflict', platform: 'x', name: 'Newer Local Rule', action: 'block', condition: 'user.followers < 3' },
      { enabled: false },
    )

    const now = Date.now()
    const normalized = normalizeLegacySnapshot({
      rules: [
        { id: 'r-conflict', name: 'Older Legacy Rule', action: 'mark', condition: 'user.followers < 99' },
        {
          id: 'r-legacy',
          name: 'Migrated Rule',
          action: 'hide',
          condition: 'tweet.text contains "spam"',
          screenNames: ['bot1'],
        },
      ],
      kv: [
        { key: 'migrated-v2', value: true },
        { key: 'migrated-v3', value: true },
        { key: 'migrated-v4', value: true },
        { key: 'migrated-v5', value: true },
        { key: 'migrated-v6', value: true },
        { key: 'rule-configs', value: { 'r-conflict': { enabled: true }, 'r-legacy': { enabled: true } } },
        { key: 'rule-stats', value: { 'r-legacy': { matched: 21 } } },
        { key: 'stats', value: { totalScanned: 800, totalMarked: 5, totalHidden: 21, totalBlocked: 2 } },
        { key: 'observer-id', value: 'legacy-obs-id' },
        { key: 'signal-consent-acknowledged', value: true },
        { key: 'twitter-about-account-rate-limit', value: { remaining: 10, resetAt: now + 60_000 } },
      ],
      blockLogs: [
        {
          id: 'log-1',
          username: 'bot1',
          userId: 'u1',
          displayName: 'Bot 1',
          ruleName: 'Migrated Rule',
          ruleId: 'r-legacy',
          tweetId: 't1',
          createdAt: '2026-07-01T00:00:00Z',
        },
      ],
      signalCache: [
        {
          accountId: 'acc-1',
          state: 'confirmed',
          signal: {
            basedIn: 'Germany',
            basedInGranularity: 'country',
            connectedRegion: null,
            connectedPlatform: 'Android App',
            likelyProxy: false,
          },
          cachedAt: now,
        },
      ],
    })

    const first = await mergeLegacyDataIntoExtensionDb(normalized)
    expect(first).toEqual({ rulesImported: 1, blockLogsImported: 1, signalCacheImported: 1 })

    // Running again is idempotent
    const second = await mergeLegacyDataIntoExtensionDb(normalized)
    expect(second).toEqual({ rulesImported: 0, blockLogsImported: 0, signalCacheImported: 0 })

    const rules = await getMergedRules()
    expect(rules).toHaveLength(2)
    // Existing rule wins on conflict
    const conflict = rules.find((r) => r.id === 'r-conflict')!
    expect(conflict.name).toBe('Newer Local Rule')
    expect(conflict.enabled).toBe(false)
    // Legacy rule imported with stats and split screenNames
    const migrated = rules.find((r) => r.id === 'r-legacy')!
    expect(migrated.name).toBe('Migrated Rule')
    expect(migrated.screenNames).toBeUndefined()
    expect(migrated.screenNameCount).toBe(1)
    expect(await getRuleScreenNames('r-legacy')).toEqual(['bot1'])
    expect(migrated.stats.matched).toBe(21)

    expect(await getStats()).toEqual({ totalScanned: 800, totalMarked: 5, totalHidden: 21, totalBlocked: 2 })
    expect(await getBlockLogs()).toHaveLength(1)
    expect(await getObserverId()).toBe('legacy-obs-id')
    expect(await getSignalConsentAcknowledged()).toBe(true)
    expect(await getTwitterRateLimitState()).toEqual({ remaining: 10, resetAt: now + 60_000 })
    const cachedSignal = await getSignalCacheEntry('acc-1')
    expect(cachedSignal?.state).toBe('confirmed')
    if (cachedSignal?.state === 'confirmed') {
      expect(cachedSignal.signal.basedIn).toBe('Germany')
    }
    expect(DB_NAME).toBe('twitter-filter')
  })
})
