import { describe, it, expect, beforeEach } from 'vitest'
import {
  getDB,
  getDailyStats,
  getPlatformStats,
  getRuleStatsMap,
  getStats,
  incrementSiteStats,
  migrateRuleStorage,
  saveRuleStatsMap,
  updateStats,
} from './db'

async function resetDb() {
  await migrateRuleStorage()
  const db = await getDB()
  const storeNames = Array.from(db.objectStoreNames)
  const tx = db.transaction(storeNames, 'readwrite')
  await Promise.all(storeNames.map((s) => tx.objectStore(s).clear()))
  await tx.done
}

beforeEach(async () => {
  await resetDb()
})

describe('incrementSiteStats (x.com content script persistence)', () => {
  it('adds deltas to existing totals instead of overwriting them (iOS init race repro)', async () => {
    await updateStats({ totalScanned: 5000, totalMarked: 300, totalHidden: 200, totalBlocked: 10 })
    await saveRuleStatsMap({ 'rule-a': { matched: 120 }, 'rule-b': { matched: 80 } })

    // A tab that processed tweets before init finished only knows its own small deltas
    await incrementSiteStats('x', { scanned: 12, hidden: 1 }, { 'rule-a': 1 })

    expect(await getStats()).toEqual({ totalScanned: 5012, totalMarked: 300, totalHidden: 201, totalBlocked: 10 })
    expect(await getRuleStatsMap()).toEqual({ 'rule-a': { matched: 121 }, 'rule-b': { matched: 80 } })
    expect((await getPlatformStats()).x).toEqual({ totalScanned: 12, totalMarked: 0, totalHidden: 1, totalBlocked: 0 })
  })

  it('accumulates concurrent increments from multiple tabs', async () => {
    await updateStats({ totalScanned: 100, totalMarked: 0, totalHidden: 0, totalBlocked: 0 })
    await Promise.all([
      incrementSiteStats('x', { scanned: 3 }, { r: 1 }),
      incrementSiteStats('x', { scanned: 4 }, { r: 2 }),
      incrementSiteStats('x', { blocked: 1 }),
    ])
    const stats = await getStats()
    expect(stats.totalScanned).toBe(107)
    expect(stats.totalBlocked).toBe(1)
    expect((await getRuleStatsMap()).r).toEqual({ matched: 3 })
    const today = Object.values(await getDailyStats())[0]
    expect(today).toEqual({ scanned: 7, marked: 0, hidden: 0, blocked: 1 })
  })

  it('is a no-op for empty or non-positive deltas', async () => {
    await updateStats({ totalScanned: 42, totalMarked: 1, totalHidden: 2, totalBlocked: 3 })
    await saveRuleStatsMap({ r: { matched: 9 } })
    await incrementSiteStats('x', { scanned: 0, hidden: -5 }, { r: 0 })
    expect(await getStats()).toEqual({ totalScanned: 42, totalMarked: 1, totalHidden: 2, totalBlocked: 3 })
    expect(await getRuleStatsMap()).toEqual({ r: { matched: 9 } })
  })
})
