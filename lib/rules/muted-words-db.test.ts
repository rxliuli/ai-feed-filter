import { beforeEach, describe, expect, it } from 'vitest'
import {
  addCustomRule,
  getDB,
  getMergedRules,
  getRuleScreenNames,
  migrateRuleStorage,
  setRuleConfig,
  updateCustomRule,
} from '@/lib/db'
import { getMutedWordsRuleId, MUTED_WORDS_RULE_NAME } from './muted-words'
import { addMutedWord, isWordMuted, toggleMutedWord, undoMutedWord } from './muted-words-db'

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

describe('muted-words-db (IndexedDB persistence)', () => {
  it('auto-creates a local collapse rule on first word and appends subsequent words', async () => {
    const first = await addMutedWord('x', '  Crypto  ')
    expect(first).toEqual({
      status: 'added',
      platform: 'x',
      ruleId: 'muted-words:x',
      ruleName: MUTED_WORDS_RULE_NAME,
      word: 'Crypto',
      createdRule: true,
      reEnabledRule: false,
    })

    const second = await addMutedWord('x', 'airdrop')
    expect(second).toEqual({
      status: 'added',
      platform: 'x',
      ruleId: 'muted-words:x',
      ruleName: MUTED_WORDS_RULE_NAME,
      word: 'airdrop',
      createdRule: false,
      reEnabledRule: false,
    })

    const rules = await getMergedRules()
    expect(rules).toHaveLength(1)
    expect(rules[0]).toMatchObject({
      id: 'muted-words:x',
      platform: 'x',
      name: MUTED_WORDS_RULE_NAME,
      action: 'mark',
      defaultAction: 'mark',
      enabled: true,
      condition: 'tweet.text contains "Crypto"\n|| tweet.text contains "airdrop"',
      source: { type: 'local' },
    })
  })

  it('keeps separate rules per platform and uses item.text on non-X sites', async () => {
    await addMutedWord('x', 'spam')
    await addMutedWord('hackernews', 'Show HN')

    const rules = await getMergedRules()
    expect(rules).toHaveLength(2)
    const xRule = rules.find((r) => r.platform === 'x')
    const hnRule = rules.find((r) => r.platform === 'hackernews')
    expect(xRule?.condition).toBe('tweet.text contains "spam"')
    expect(hnRule?.condition).toBe('item.text contains "Show HN"')
  })

  it('deduplicates case-insensitively and re-enables a disabled rule', async () => {
    await addMutedWord('x', 'Crypto')
    await setRuleConfig('muted-words:x', { enabled: false })

    const dup = await addMutedWord('x', 'crypto')
    expect(dup).toEqual({
      status: 'duplicate',
      platform: 'x',
      ruleId: 'muted-words:x',
      ruleName: MUTED_WORDS_RULE_NAME,
      word: 'crypto',
      reEnabledRule: true,
    })

    const [rule] = await getMergedRules()
    expect(rule?.enabled).toBe(true)
  })

  it('preserves user rename, custom action, and attached screenNames when appending', async () => {
    await addMutedWord('x', 'spam')
    await updateCustomRule({
      id: 'muted-words:x',
      platform: 'x',
      name: 'My Custom Mute List',
      action: 'hide',
      condition: 'tweet.text contains "spam"',
      screenNames: ['bot_user'],
      source: { type: 'local' },
    })

    const res = await addMutedWord('x', 'scam')
    expect(res).toMatchObject({
      status: 'added',
      ruleId: 'muted-words:x',
      ruleName: 'My Custom Mute List',
    })

    const [rule] = await getMergedRules()
    expect(rule?.name).toBe('My Custom Mute List')
    expect(rule?.action).toBe('hide')
    expect(rule?.screenNameCount).toBe(1)
    expect(await getRuleScreenNames('muted-words:x')).toEqual(['bot_user'])
  })

  it('does not mutate a published rule and allocates a separate local fallback rule', async () => {
    await addCustomRule(
      {
        id: getMutedWordsRuleId('x'),
        platform: 'x',
        name: 'Published Muted Words',
        action: 'mark',
        condition: 'tweet.text contains "old"',
        source: { type: 'published', remoteId: 'remote-1' },
      },
      { enabled: true },
    )

    const added1 = await addMutedWord('x', 'new1')
    expect(added1.status).toBe('added')
    if (added1.status !== 'added') return
    expect(added1.ruleId.startsWith('muted-words:x:')).toBe(true)
    expect(added1.createdRule).toBe(true)

    const added2 = await addMutedWord('x', 'new2')
    expect(added2).toMatchObject({
      status: 'added',
      ruleId: added1.ruleId,
      createdRule: false,
    })

    const rules = await getMergedRules()
    expect(rules).toHaveLength(2)
    expect(rules.find((r) => r.id === 'muted-words:x')?.condition).toBe('tweet.text contains "old"')
    expect(rules.find((r) => r.id === added1.ruleId)?.condition).toBe(
      'tweet.text contains "new1"\n|| tweet.text contains "new2"',
    )
  })

  it('undoes individual words cleanly and deletes rule when last word is removed', async () => {
    const first = await addMutedWord('x', 'alpha')
    const second = await addMutedWord('x', 'beta')
    expect(first.status === 'added' && second.status === 'added').toBe(true)

    // Undo first word while second remains
    const undo1 = await undoMutedWord({ platform: 'x', ruleId: 'muted-words:x', word: 'alpha' })
    expect(undo1).toEqual({ undone: true, deletedRule: false })
    let rules = await getMergedRules()
    expect(rules).toHaveLength(1)
    expect(rules[0]?.condition).toBe('tweet.text contains "beta"')

    // Undo remaining word → auto-delete empty rule
    const undo2 = await undoMutedWord({ platform: 'x', ruleId: 'muted-words:x', word: 'beta' })
    expect(undo2).toEqual({ undone: true, deletedRule: true })
    rules = await getMergedRules()
    expect(rules).toHaveLength(0)
  })

  it('restores disabled state when undoing a word that re-enabled a disabled rule', async () => {
    await addMutedWord('x', 'alpha')
    await setRuleConfig('muted-words:x', { enabled: false })

    const second = await addMutedWord('x', 'beta')
    expect(second).toMatchObject({ status: 'added', reEnabledRule: true })

    const undone = await undoMutedWord({
      platform: 'x',
      ruleId: 'muted-words:x',
      word: 'beta',
      restoreDisabled: true,
    })
    expect(undone).toEqual({ undone: true, deletedRule: false })

    const [rule] = await getMergedRules()
    expect(rule?.enabled).toBe(false)
    expect(rule?.condition).toBe('tweet.text contains "alpha"')
  })

  it('serializes concurrent addMutedWord calls without losing words', async () => {
    await Promise.all([addMutedWord('x', 'word1'), addMutedWord('x', 'word2'), addMutedWord('x', 'word3')])

    const [rule] = await getMergedRules()
    expect(rule?.condition).toBe(
      'tweet.text contains "word1"\n|| tweet.text contains "word2"\n|| tweet.text contains "word3"',
    )
  })

  it('checks active mute status and toggles words on/off with bidirectional Undo', async () => {
    expect(await isWordMuted('x', 'Crypto')).toBe(false)

    // First toggle adds word and creates rule
    const added = await toggleMutedWord('x', 'Crypto')
    expect(added).toMatchObject({ status: 'added', ruleId: 'muted-words:x', word: 'Crypto', createdRule: true })
    expect(await isWordMuted('x', 'crypto')).toBe(true)

    // Customize rule name and action to verify Undo after full deletion preserves them
    await updateCustomRule({
      id: 'muted-words:x',
      platform: 'x',
      name: 'Custom Mutes',
      description: 'Keep my custom desc',
      action: 'hide',
      condition: 'tweet.text contains "Crypto"',
      source: { type: 'local' },
    })

    // Second toggle removes word and auto-deletes empty rule
    const removed = await toggleMutedWord('x', 'crypto')
    expect(removed).toEqual({
      status: 'removed',
      platform: 'x',
      ruleId: 'muted-words:x',
      ruleName: 'Custom Mutes',
      word: 'crypto',
      deletedRule: true,
      restorableRule: {
        name: 'Custom Mutes',
        description: 'Keep my custom desc',
        action: 'hide',
      },
    })
    expect(await isWordMuted('x', 'crypto')).toBe(false)
    expect(await getMergedRules()).toHaveLength(0)

    // Undo removal re-creates the rule preserving name, description, and action
    const remuted = await undoMutedWord({
      kind: 'remute',
      platform: 'x',
      ruleId: 'muted-words:x',
      word: 'crypto',
      restoreRule: removed.status === 'removed' ? removed.restorableRule : undefined,
    })
    expect(remuted).toEqual({ undone: true, deletedRule: false })
    expect(await isWordMuted('x', 'Crypto')).toBe(true)
    const [restored] = await getMergedRules()
    expect(restored).toMatchObject({
      id: 'muted-words:x',
      name: 'Custom Mutes',
      description: 'Keep my custom desc',
      action: 'hide',
      enabled: true,
      condition: 'tweet.text contains "crypto"',
    })
  })

  it('treats disabled rule words as not actively muted and re-enables on toggle', async () => {
    await addMutedWord('x', 'Crypto')
    await setRuleConfig('muted-words:x', { enabled: false })

    expect(await isWordMuted('x', 'crypto')).toBe(false)
    const res = await toggleMutedWord('x', 'crypto')
    expect(res).toMatchObject({ status: 'duplicate', reEnabledRule: true })
    expect(await isWordMuted('x', 'crypto')).toBe(true)
  })
})
