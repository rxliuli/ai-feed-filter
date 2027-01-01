import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearSessionCache,
  getCachedAuthUser,
  getCachedSubscription,
  setCachedAuthUser,
  setCachedSubscription,
} from './session-cache'
import type { AuthUser, RemoteSubscriptionInfo } from '@/lib/api/filter-server'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key)
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value))
    },
  }
}

const SAMPLE_USER: AuthUser = {
  id: 'usr_1',
  email: 'alice@example.com',
  name: 'Alice',
  displayName: 'Alice',
}

const SAMPLE_PRO_SUB: RemoteSubscriptionInfo = {
  tier: 'pro',
  active: true,
  isPro: true,
  status: 'active',
  subscriptionId: 'esub_1',
  currentPeriodStart: '2026-11-01T00:00:00Z',
  currentPeriodEnd: '2026-12-01T00:00:00Z',
  cancelAtPeriodEnd: false,
  entitlements: {
    dailyAiLimit: 10000,
    dailyAiCreditLimit: 30000,
    dailyAiTokenCap: 5000000,
    maxCustomAiTopics: 10,
    maxSubscribedRules: 100,
    askAiEnabled: true,
    dailyAskAiLimit: 50,
  },
  billingConfigured: true,
  askAiUsage: { used: 0, limit: 50, remaining: 50, resetAt: '2026-11-25T00:00:00Z' },
}

describe('session-cache', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    })
  })

  it('persists and restores auth user and subscription keyed by userId', () => {
    expect(getCachedAuthUser()).toBeUndefined()
    expect(getCachedSubscription('usr_1')).toBeUndefined()

    setCachedAuthUser(SAMPLE_USER)
    setCachedSubscription('usr_1', SAMPLE_PRO_SUB)

    expect(getCachedAuthUser()).toEqual(SAMPLE_USER)
    expect(getCachedSubscription('usr_1')).toEqual(SAMPLE_PRO_SUB)
    // Different user must never inherit another account's cached subscription
    expect(getCachedSubscription('usr_2')).toBeUndefined()
  })

  it('clears both caches on clearSessionCache()', () => {
    setCachedAuthUser(SAMPLE_USER)
    setCachedSubscription('usr_1', SAMPLE_PRO_SUB)

    clearSessionCache()

    expect(getCachedAuthUser()).toBeUndefined()
    expect(getCachedSubscription('usr_1')).toBeUndefined()
  })
})
