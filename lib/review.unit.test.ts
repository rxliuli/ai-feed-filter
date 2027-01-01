import { afterEach, describe, expect, it, vi } from 'vitest'
import { FEEDBACK_URL, hasFilteredAction, reviewPrompt } from './review'

const DAY_MS = 24 * 60 * 60 * 1000
const T0 = new Date(2026, 10, 1, 12, 0, 0).getTime()

function createMemoryArea(store: Record<string, unknown>) {
  return {
    get: vi.fn(async (keys?: string | string[]) => {
      if (!keys) return { ...store }
      const list = Array.isArray(keys) ? keys : [keys]
      const out: Record<string, unknown> = {}
      for (const k of list) {
        if (k in store) out[k] = store[k]
      }
      return out
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(store, items)
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys]
      for (const k of list) delete store[k]
    }),
  }
}

function stubBrowser(runtimeUrl: string, userAgent = 'Mozilla/5.0 Chrome/130.0.0.0') {
  const localStore: Record<string, unknown> = {}
  const syncStore: Record<string, unknown> = {}

  vi.stubGlobal('browser', {
    runtime: {
      id: new URL(runtimeUrl).hostname,
      getURL: () => runtimeUrl,
    },
    storage: {
      local: createMemoryArea(localStore),
      sync: createMemoryArea(syncStore),
    },
  })
  vi.stubGlobal('navigator', { userAgent })
  reviewPrompt.resetSessionCache()
  return { localStore, syncStore }
}

afterEach(() => {
  reviewPrompt.resetSessionCache()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('twitter-filter reviewPrompt', () => {
  it('resolves store review URLs for Chrome, Edge, Firefox, and Safari', () => {
    stubBrowser('chrome-extension://ejhilomfbamkbfehkjbhemkpaghpcglj/')
    expect(reviewPrompt.getStoreReviewUrl()).toBe(
      'https://chromewebstore.google.com/detail/feed-filter-for-twitter/ejhilomfbamkbfehkjbhemkpaghpcglj/reviews',
    )

    // Edge matched via embedded extension ID
    stubBrowser('chrome-extension://bidmffpjhlmfnfmnbfhhakpnbikcbehj/')
    expect(reviewPrompt.getStoreReviewUrl()).toBe(
      'https://microsoftedge.microsoft.com/addons/detail/bidmffpjhlmfnfmnbfhhakpnbikcbehj',
    )

    // Edge matched via User-Agent when running unpacked
    stubBrowser('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/', 'Mozilla/5.0 Chrome/130.0.0.0 Edg/130.0.0.0')
    expect(reviewPrompt.getStoreReviewUrl()).toBe(
      'https://microsoftedge.microsoft.com/addons/detail/bidmffpjhlmfnfmnbfhhakpnbikcbehj',
    )

    stubBrowser('moz-extension://12345678-1234-1234-1234-1234567890ab/')
    expect(reviewPrompt.getStoreReviewUrl()).toBe('https://addons.mozilla.org/firefox/addon/twitter-filter/reviews/')

    stubBrowser('safari-web-extension://12345678-1234-1234-1234-1234567890ab/')
    expect(reviewPrompt.getStoreReviewUrl()).toBe('https://apps.apple.com/app/id6759207345?action=write-review')

    expect(FEEDBACK_URL).toBe('https://store.rxliuli.com/support')
  })

  it('requires 7 install days and 5 distinct active days (deduping same-day events)', async () => {
    stubBrowser('chrome-extension://ejhilomfbamkbfehkjbhemkpaghpcglj/')
    await reviewPrompt.ensureInstalled(T0)

    // 4 distinct days with repeated events on each day is not enough
    for (let day = 0; day < 4; day++) {
      await reviewPrompt.recordAction(T0 + day * DAY_MS)
      await reviewPrompt.recordAction(T0 + day * DAY_MS + 60_000)
    }
    expect((await reviewPrompt.getMeta(T0 + 7 * DAY_MS)).visible).toBe(false)

    // 5th distinct active day satisfies active-days threshold, still gated by 7 install days
    await reviewPrompt.recordAction(T0 + 4 * DAY_MS)
    expect((await reviewPrompt.getMeta(T0 + 6 * DAY_MS)).visible).toBe(false)

    expect(await reviewPrompt.getMeta(T0 + 7 * DAY_MS)).toMatchObject({
      visible: true,
      canSnooze: true,
      activeDays: 5,
      browser: 'chrome',
      reviewUrl:
        'https://chromewebstore.google.com/detail/feed-filter-for-twitter/ejhilomfbamkbfehkjbhemkpaghpcglj/reviews',
    })
  })

  it('follows Close-as-Snooze lifecycle (14d snooze once, then permanent dismiss) and markReviewed', async () => {
    const { syncStore } = stubBrowser('chrome-extension://ejhilomfbamkbfehkjbhemkpaghpcglj/')
    await reviewPrompt.ensureInstalled(T0)
    for (let day = 0; day < 5; day++) {
      await reviewPrompt.recordAction(T0 + day * DAY_MS)
    }

    const tEligible = T0 + 7 * DAY_MS
    expect((await reviewPrompt.getMeta(tEligible)).visible).toBe(true)

    // 1st close -> snooze 14 days
    await reviewPrompt.snooze(tEligible)
    expect(syncStore['extport-review-state']).toEqual({
      status: 'snoozed',
      snoozedUntil: tEligible + 14 * DAY_MS,
      snoozeCount: 1,
    })
    expect((await reviewPrompt.getMeta(tEligible + 13 * DAY_MS)).visible).toBe(false)
    expect(await reviewPrompt.getMeta(tEligible + 14 * DAY_MS)).toMatchObject({
      visible: true,
      canSnooze: false,
    })

    // 2nd close -> permanent dismiss
    await reviewPrompt.snooze(tEligible + 14 * DAY_MS)
    expect(syncStore['extport-review-state']).toEqual({
      status: 'dismissed',
      snoozeCount: 2,
    })
    expect((await reviewPrompt.getMeta(tEligible + 60 * DAY_MS)).visible).toBe(false)

    // Reviewed state also permanently hides prompt
    delete syncStore['extport-review-state']
    expect((await reviewPrompt.getMeta(tEligible)).visible).toBe(true)
    await reviewPrompt.markReviewed()
    expect(syncStore['extport-review-state']).toEqual({ status: 'reviewed' })
    expect((await reviewPrompt.getMeta(tEligible + 60 * DAY_MS)).visible).toBe(false)
  })
})

describe('hasFilteredAction', () => {
  it('ignores scan-only, zero, and negative deltas', () => {
    expect(hasFilteredAction({})).toBe(false)
    expect(hasFilteredAction({ scanned: 25 })).toBe(false)
    expect(hasFilteredAction({ scanned: 10, marked: 0, hidden: 0, blocked: 0 })).toBe(false)
    expect(hasFilteredAction({ scanned: 10, hidden: -5 })).toBe(false)
  })

  it('returns true whenever marked, hidden, or blocked is positive', () => {
    expect(hasFilteredAction({ marked: 1 })).toBe(true)
    expect(hasFilteredAction({ hidden: 2 })).toBe(true)
    expect(hasFilteredAction({ blocked: 1 })).toBe(true)
    expect(hasFilteredAction({ scanned: 5, marked: 1, hidden: -3 })).toBe(true)
  })
})
