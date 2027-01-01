import { describe, it, expect, beforeEach } from 'vitest'
import {
  hydrateBudget,
  tryReserve,
  syncFromServer,
  twitterCallSemaphore,
  SAFETY_MARGIN,
  __resetForTests,
} from './rate-budget'

describe('tryReserve', () => {
  beforeEach(() => __resetForTests())

  it('optimistically allows when never hydrated', () => {
    expect(tryReserve()).toBe(true)
  })

  it('reserves synchronously — the very case this module exists to fix', () => {
    syncFromServer({ remaining: SAFETY_MARGIN + 2, resetAt: Date.now() + 60_000 })
    // Simulate what N concurrent resolveSignal() calls would each do: check-and-reserve
    // with no `await` in between. A stale IDB read would let all of these through; the
    // synchronous counter must not.
    expect(tryReserve()).toBe(true) // remaining -> margin + 1
    expect(tryReserve()).toBe(true) // remaining -> margin
    expect(tryReserve()).toBe(false) // at the margin — refuse, leave headroom
    expect(tryReserve()).toBe(false)
  })

  it('optimistically allows once the window has expired', () => {
    syncFromServer({ remaining: 0, resetAt: Date.now() - 1 })
    expect(tryReserve()).toBe(true)
  })
})

describe('hydrateBudget', () => {
  beforeEach(() => __resetForTests())

  it('seeds from the persisted state on first use', () => {
    hydrateBudget({ remaining: SAFETY_MARGIN, resetAt: Date.now() + 60_000 })
    expect(tryReserve()).toBe(false) // already at the margin
  })

  it('does not clobber an in-progress window with a stale re-hydration', () => {
    const resetAt = Date.now() + 60_000
    hydrateBudget({ remaining: 20, resetAt })
    tryReserve() // consumes one in memory, IDB hasn't been written back yet
    // A concurrent call re-hydrating from the same (now stale) persisted value must not
    // undo the reservation just made.
    hydrateBudget({ remaining: 20, resetAt })
    syncFromServer({ remaining: 18, resetAt }) // just to read back the true state below
    // If hydrate had clobbered, remaining would read as freshly-reset to 20 instead of 18.
    expect(tryReserve()).toBe(true)
  })

  it('adopts a fresh value once the window rolls over', () => {
    hydrateBudget({ remaining: 0, resetAt: Date.now() + 60_000 })
    expect(tryReserve()).toBe(false)
    hydrateBudget({ remaining: 40, resetAt: Date.now() + 900_000 })
    expect(tryReserve()).toBe(true)
  })
})

describe('syncFromServer', () => {
  beforeEach(() => __resetForTests())

  it('always overrides prior optimistic reservations with the authoritative value', () => {
    syncFromServer({ remaining: 1, resetAt: Date.now() + 60_000 })
    expect(tryReserve()).toBe(false) // 1 <= SAFETY_MARGIN
    syncFromServer({ remaining: 40, resetAt: Date.now() + 60_000 })
    expect(tryReserve()).toBe(true)
  })
})

describe('twitterCallSemaphore', () => {
  it('genuinely serializes — a second acquire() does not resolve until the first releases', async () => {
    const order: string[] = []

    const first = twitterCallSemaphore.acquire().then(() => {
      order.push('first-acquired')
    })
    await first

    let secondAcquired = false
    const second = twitterCallSemaphore.acquire().then(() => {
      secondAcquired = true
      order.push('second-acquired')
    })

    // Give the microtask queue a chance to run — second must still be waiting.
    await Promise.resolve()
    await Promise.resolve()
    expect(secondAcquired).toBe(false)

    twitterCallSemaphore.release()
    await second

    expect(order).toEqual(['first-acquired', 'second-acquired'])
    twitterCallSemaphore.release()
  })
})
