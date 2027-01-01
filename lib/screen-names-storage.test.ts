import { describe, it, expect, beforeEach } from 'vitest'
import {
  addCustomRule,
  deleteCustomRule,
  forEachRuleScreenNameChunk,
  getDB,
  getMergedRules,
  getRuleScreenNames,
  migrateRuleStorage,
  replaceRuleScreenNames,
  SCREEN_NAMES_CHUNK_SIZE,
  streamImportRule,
} from './db'
import { mergeLegacyDataIntoExtensionDb, normalizeLegacySnapshot } from './legacy-migration'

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

describe('cold/hot split storage for rule screenNames', () => {
  it('stores screenNames in separate rule-screen-names store and keeps rules store metadata-only', async () => {
    const names = ['alice', 'bob', 'charlie']
    await addCustomRule(
      {
        id: 'rule-split-1',
        platform: 'x',
        name: 'Split Rule',
        action: 'hide',
        screenNames: names,
      },
      { enabled: true },
    )

    // Raw record in `rules` store must NOT carry the screenNames array
    const db = await getDB()
    const rawRecord = await db.get('rules', 'rule-split-1')
    expect(rawRecord.screenNames).toBeUndefined()
    expect(rawRecord.screenNameCount).toBe(3)

    // getMergedRules returns metadata only (no screenNames array loaded into memory!)
    const merged = await getMergedRules()
    expect(merged).toHaveLength(1)
    expect(merged[0]!.screenNames).toBeUndefined()
    expect(merged[0]!.screenNameCount).toBe(3)

    // On-demand read returns all screenNames in exact order
    const loaded = await getRuleScreenNames('rule-split-1')
    expect(loaded).toEqual(names)
  })

  it('chunks large screenNames lists across multiple IDB records and cleans them up on replace/delete', async () => {
    // Create a list spanning 3 chunks (2 * CHUNK_SIZE + 5)
    const total = SCREEN_NAMES_CHUNK_SIZE * 2 + 5
    const bigList = Array.from({ length: total }, (_, i) => `user_${i}`)

    await addCustomRule(
      {
        id: 'rule-big',
        platform: 'x',
        name: 'Big Rule',
        action: 'block',
        screenNames: bigList,
      },
      { enabled: true },
    )

    const chunksSeen: number[] = []
    let counted = 0
    await forEachRuleScreenNameChunk('rule-big', (chunk) => {
      chunksSeen.push(chunk.length)
      counted += chunk.length
    })
    expect(chunksSeen).toEqual([SCREEN_NAMES_CHUNK_SIZE, SCREEN_NAMES_CHUNK_SIZE, 5])
    expect(counted).toBe(total)

    // Replace with smaller list removes orphaned chunks
    await replaceRuleScreenNames('rule-big', ['only_one'])
    expect(await getRuleScreenNames('rule-big')).toEqual(['only_one'])
    const [afterReplace] = await getMergedRules()
    expect(afterReplace!.screenNameCount).toBe(1)

    // Delete removes all chunks cleanly
    await deleteCustomRule('rule-big')
    expect(await getRuleScreenNames('rule-big')).toEqual([])
    expect(await getMergedRules()).toHaveLength(0)
  })

  it('supports streaming chunk import via streamImportRule', async () => {
    await streamImportRule(
      {
        id: 'rule-streamed',
        platform: 'x',
        name: 'Streamed Rule',
        action: 'hide',
      },
      { enabled: true },
      async (writeChunk) => {
        await writeChunk(0, ['u1', 'u2'])
        await writeChunk(1, ['u3'])
      },
      3,
    )

    const [rule] = await getMergedRules()
    expect(rule!.id).toBe('rule-streamed')
    expect(rule!.screenNameCount).toBe(3)
    expect(rule!.screenNames).toBeUndefined()
    expect(await getRuleScreenNames('rule-streamed')).toEqual(['u1', 'u2', 'u3'])
  })

  it('migrates legacy x.com snapshot screenNames into separate store without keeping inline array', async () => {
    const normalized = normalizeLegacySnapshot({
      rules: [
        {
          id: 'legacy-1',
          name: 'Legacy List',
          action: 'block',
          screenNames: ['spam1', 'spam2', 'spam3'],
        },
      ],
      kv: [
        { key: 'migrated-v2', value: true },
        { key: 'migrated-v3', value: true },
        { key: 'migrated-v4', value: true },
        { key: 'migrated-v5', value: true },
        { key: 'migrated-v6', value: true },
        { key: 'rule-configs', value: { 'legacy-1': { enabled: true } } },
      ],
      blockLogs: [],
      signalCache: [],
    })

    await mergeLegacyDataIntoExtensionDb(normalized)

    const db = await getDB()
    const raw = await db.get('rules', 'legacy-1')
    expect(raw.screenNames).toBeUndefined()
    expect(raw.screenNameCount).toBe(3)

    expect(await getRuleScreenNames('legacy-1')).toEqual(['spam1', 'spam2', 'spam3'])
  })
})
