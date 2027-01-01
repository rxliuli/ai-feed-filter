import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createDefaultAiSettings, mergeWithBuiltinPresets } from './presets'
import {
  applyByokSettingsChange,
  disableAllAiTopicsIfNoByok,
  getAiContentConfig,
  getAiSettings,
  hasActiveByok,
  saveAiSettings,
} from './settings'
import { clearToken, setToken } from '@/lib/auth/token'

function createMemoryBrowserStorage() {
  const store = new Map<string, unknown>()
  return {
    store,
    storage: {
      local: {
        get: vi.fn(async (keys?: string | string[] | null) => {
          if (!keys) return Object.fromEntries(store.entries())
          const list = Array.isArray(keys) ? keys : [keys]
          const out: Record<string, unknown> = {}
          for (const k of list) {
            if (store.has(k)) out[k] = store.get(k)
          }
          return out
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) {
            store.set(k, structuredClone(v))
          }
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys]
          for (const k of list) store.delete(k)
        }),
      },
    },
  }
}

describe('AI Filter auth & BYOK state transitions', () => {
  let mem: ReturnType<typeof createMemoryBrowserStorage>

  beforeEach(() => {
    mem = createMemoryBrowserStorage()
    ;(globalThis as any).browser = { storage: mem.storage }
  })

  it('starts with all built-in topics disabled and no provider when signed out without BYOK', async () => {
    const settings = await getAiSettings()
    expect(settings.topics.every((t) => !t.enabled)).toBe(true)
    expect(hasActiveByok(settings)).toBe(false)

    const config = await getAiContentConfig()
    expect(config.hasProvider).toBe(false)
    expect(config.providerKind).toBe('shared-server')
    expect(config.topics.every((t) => !t.enabled)).toBe(true)
    expect('byokApiKey' in config).toBe(false)
  })

  it('disables all enabled AI topics on sign-out when BYOK is not active', async () => {
    await setToken('tok_valid')
    const base = createDefaultAiSettings()
    await saveAiSettings({
      ...base,
      topics: base.topics.map((t) => (t.id === 'politics' || t.id === 'rage_bait' ? { ...t, enabled: true } : t)),
    })

    // While signed in, topics are active
    const signedInConfig = await getAiContentConfig()
    expect(signedInConfig.hasProvider).toBe(true)
    expect(signedInConfig.topics.filter((t) => t.enabled).map((t) => t.id)).toEqual(['rage_bait', 'politics'])

    // Sign out -> disableAllAiTopicsIfNoByok disables all enabled topics
    await clearToken()
    const changed = await disableAllAiTopicsIfNoByok()
    expect(changed).toBe(true)

    const afterLogout = await getAiSettings()
    expect(afterLogout.topics.every((t) => !t.enabled)).toBe(true)

    // Calling again is idempotent and does not rewrite storage
    const setCallsBefore = mem.storage.local.set.mock.calls.length
    expect(await disableAllAiTopicsIfNoByok()).toBe(false)
    expect(mem.storage.local.set.mock.calls.length).toBe(setCallsBefore)
  })

  it('preserves enabled AI topics on sign-out when BYOK is active with a non-empty key', async () => {
    await setToken('tok_valid')
    const base = createDefaultAiSettings()
    await saveAiSettings({
      ...base,
      useByok: true,
      byokApiKey: 'apikey_personal_123',
      topics: base.topics.map((t) => (t.id === 'crypto' ? { ...t, enabled: true } : t)),
    })

    await clearToken()
    const changed = await disableAllAiTopicsIfNoByok()
    expect(changed).toBe(false)

    const afterLogout = await getAiSettings()
    expect(afterLogout.topics.find((t) => t.id === 'crypto')?.enabled).toBe(true)

    const config = await getAiContentConfig()
    expect(config.hasProvider).toBe(true)
    expect(config.providerKind).toBe('byok')
    expect(config.topics.find((t) => t.id === 'crypto')?.enabled).toBe(true)
    // Security invariant: never expose BYOK key to content script
    expect(JSON.stringify(config)).not.toContain('apikey_personal_123')
  })

  it('treats useByok=true with blank/whitespace API key as inactive and disables topics on sign-out', async () => {
    const base = createDefaultAiSettings()
    await saveAiSettings({
      ...base,
      useByok: true,
      byokApiKey: '   ',
      topics: base.topics.map((t) => (t.id === 'politics' ? { ...t, enabled: true } : t)),
    })

    expect(await disableAllAiTopicsIfNoByok()).toBe(true)
    const after = await getAiSettings()
    expect(after.topics.every((t) => !t.enabled)).toBe(true)
  })

  it('never leaks enabled=true topics to content script if storage somehow had stale enabled topics while unauthenticated', async () => {
    const base = createDefaultAiSettings()
    await saveAiSettings({
      ...base,
      topics: base.topics.map((t) => (t.id === 'politics' ? { ...t, enabled: true } : t)),
    })

    const config = await getAiContentConfig()
    expect(config.hasProvider).toBe(false)
    expect(config.topics.every((t) => !t.enabled)).toBe(true)
  })

  it('disables all topics when turning off BYOK or clearing the key while signed out', () => {
    const base = createDefaultAiSettings()
    const withByok = {
      ...base,
      useByok: true,
      byokApiKey: 'apikey_123',
      topics: base.topics.map((t) => (t.id === 'spoilers' ? { ...t, enabled: true } : t)),
    }

    // Signed out + turn off BYOK -> topics disabled
    const offSignedOut = applyByokSettingsChange(withByok, { useByok: false }, false)
    expect(offSignedOut.disabledTopics).toBe(true)
    expect(offSignedOut.next.topics.every((t) => !t.enabled)).toBe(true)

    // Signed out + clear key -> topics disabled
    const clearedSignedOut = applyByokSettingsChange(withByok, { byokApiKey: '', useByok: false }, false)
    expect(clearedSignedOut.disabledTopics).toBe(true)
    expect(clearedSignedOut.next.topics.every((t) => !t.enabled)).toBe(true)

    // Signed in + turn off BYOK -> topics stay enabled (seamlessly falls back to shared free tier)
    const offSignedIn = applyByokSettingsChange(withByok, { useByok: false }, true)
    expect(offSignedIn.disabledTopics).toBe(false)
    expect(offSignedIn.next.topics.find((t) => t.id === 'spoilers')?.enabled).toBe(true)
  })

  it('migrates legacy saved settings with master enabled=false by keeping all topics disabled', () => {
    const base = createDefaultAiSettings()
    const migrated = mergeWithBuiltinPresets({
      enabled: false,
      topics: base.topics.map((t) => (t.id === 'politics' ? { ...t, enabled: true } : t)),
    })
    expect(migrated.topics.every((t) => !t.enabled)).toBe(true)
  })

  it('trims extra enabled custom topics to Free limit (1) when turning off BYOK while signed in, and clamps getAiContentConfig on shared-server', async () => {
    await setToken('tok_valid')
    const base = createDefaultAiSettings()
    const custom1 = {
      id: 'custom_1',
      name: 'GTA 6',
      description: 'GTA 6 spoilers',
      prompt: 'GTA 6 spoilers',
      enabled: true,
      threshold: 0.75,
      negativeExamples: [],
      matched: 0,
    }
    const custom2 = {
      id: 'custom_2',
      name: 'Betting',
      description: 'Sports betting',
      prompt: 'Sports betting',
      enabled: true,
      threshold: 0.75,
      negativeExamples: [],
      matched: 0,
    }

    const withByok = {
      ...base,
      useByok: true,
      byokApiKey: 'apikey_123',
      topics: [...base.topics, custom1, custom2],
    }

    // In BYOK mode, both custom topics stay enabled
    await saveAiSettings(withByok)
    const byokConfig = await getAiContentConfig()
    expect(byokConfig.topics.filter((t) => t.enabled).map((t) => t.id)).toEqual(['custom_1', 'custom_2'])

    // Turning off BYOK while signed in keeps first custom topic and disables extras
    const transition = applyByokSettingsChange(withByok, { useByok: false }, true)
    expect(transition.disabledTopics).toBe(false)
    expect(transition.trimmedCustomTopics).toBe(true)
    expect(transition.next.topics.find((t) => t.id === 'custom_1')?.enabled).toBe(true)
    expect(transition.next.topics.find((t) => t.id === 'custom_2')?.enabled).toBe(false)

    // Defense-in-depth: even if storage had 2 enabled custom topics without BYOK, getAiContentConfig clamps to 1
    await saveAiSettings({ ...withByok, useByok: false })
    const sharedConfig = await getAiContentConfig()
    expect(sharedConfig.providerKind).toBe('shared-server')
    expect(sharedConfig.topics.filter((t) => t.enabled).map((t) => t.id)).toEqual(['custom_1'])
  })

  it('never leaks custom byokEndpoint or byokModel to AiContentConfig while updating topicsSignature on provider/model switch', async () => {
    const base = createDefaultAiSettings()
    const enabledTopics = base.topics.map((t) => (t.id === 'politics' ? { ...t, enabled: true } : t))

    // Default TypeSafe BYOK
    await saveAiSettings({
      ...base,
      useByok: true,
      byokApiKey: 'apikey_default',
      topics: enabledTopics,
    })
    const defaultConfig = await getAiContentConfig()

    // Switch to OpenCode Go + jev-1.16
    await saveAiSettings({
      ...base,
      useByok: true,
      byokApiKey: 'oc_secret_key',
      byokEndpoint: 'https://opencode.ai/inference/go/systemone/v1/systemone',
      byokModel: 'jev-1.16',
      topics: enabledTopics,
    })
    const openCode16Config = await getAiContentConfig()

    // Security invariant: never expose API key, endpoint URL, or model ID to MAIN-world content script
    const serialized = JSON.stringify(openCode16Config)
    expect(serialized).not.toContain('oc_secret_key')
    expect(serialized).not.toContain('opencode.ai')
    expect(serialized).not.toContain('jev-1.16')
    expect('byokEndpoint' in openCode16Config).toBe(false)
    expect('byokModel' in openCode16Config).toBe(false)

    // Signature changes so content scripts invalidate their in-memory aiScoreCache
    expect(openCode16Config.topicsSignature).not.toBe(defaultConfig.topicsSignature)

    // Switching model from jev-1.16 -> jev-1.14 changes topicsSignature again
    const switchedModel = applyByokSettingsChange(await getAiSettings(), { byokModel: 'jev-1.14' }, false)
    expect(switchedModel.next.byokModel).toBe('jev-1.14')
    await saveAiSettings(switchedModel.next)
    const openCode14Config = await getAiContentConfig()
    expect(openCode14Config.topicsSignature).not.toBe(openCode16Config.topicsSignature)

    // Clearing custom endpoint & model restores default signature
    const reset = applyByokSettingsChange(switchedModel.next, { byokEndpoint: '   ', byokModel: '' }, false)
    expect(reset.next.byokEndpoint).toBeUndefined()
    expect(reset.next.byokModel).toBeUndefined()
    await saveAiSettings(reset.next)
    const resetConfig = await getAiContentConfig()
    expect(resetConfig.topicsSignature).toBe(defaultConfig.topicsSignature)
  })
})
