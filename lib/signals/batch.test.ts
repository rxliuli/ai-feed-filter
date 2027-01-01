import { describe, it, expect, vi, afterEach } from 'vitest'
import { getSignalsBatch, submitSignalsBatch } from '@/lib/api/filter-server'
import { getSignalCacheEntries, setSignalCacheBatch } from '@/lib/db'

describe('Batched community signals client', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('persists and reads confirmed + unconfirmed signals in a single IndexedDB batch transaction', async () => {
    await setSignalCacheBatch([
      {
        accountId: 'batch-idb-1',
        state: 'confirmed',
        signal: {
          basedIn: 'India',
          basedInGranularity: 'country',
          connectedRegion: 'India',
          connectedPlatform: 'iOS',
          likelyProxy: false,
        },
      },
      { accountId: 'batch-idb-2', state: 'unconfirmed' },
    ])

    const result = await getSignalCacheEntries(['batch-idb-1', 'batch-idb-2', 'batch-idb-missing', 'batch-idb-1'])
    const first = result['batch-idb-1']
    expect(first?.state).toBe('confirmed')
    expect(first?.state === 'confirmed' ? first.signal.basedIn : null).toBe('India')
    expect(result['batch-idb-2']?.state).toBe('unconfirmed')
    expect(result['batch-idb-missing']).toBeUndefined()
  })

  it('POSTs /api/signals/batch in chunks of 50 and deduplicates IDs', async () => {
    const calls: string[][] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { accountIds: string[] }
      calls.push(body.accountIds)
      const data: Record<string, { basedIn: { value: string; granularity: 'country' } } | null> = {}
      for (const id of body.accountIds) {
        data[id] = id === 'acct-0' ? { basedIn: { value: 'Nigeria', granularity: 'country' } } : null
      }
      return new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const ids = [...Array.from({ length: 55 }, (_, i) => `acct-${i}`), 'acct-0']
    const res = await getSignalsBatch(ids)

    expect(calls).toHaveLength(2)
    expect(calls[0]).toHaveLength(50)
    expect(calls[1]).toHaveLength(5)
    expect(res['acct-0']?.basedIn).toEqual({ value: 'Nigeria', granularity: 'country' })
    expect(res['acct-54']).toBeNull()
  })

  it('POSTs /api/signals/observations in chunks of 25 and deduplicates by accountId (latest wins)', async () => {
    const batches: Array<{ observerId: string | null; count: number; firstId: string; firstBasedIn?: string | null }> =
      []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const headers = new Headers(init?.headers)
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        observations: Array<{ accountId: string; basedIn?: string | null }>
      }
      batches.push({
        observerId: headers.get('X-Observer-Id'),
        count: body.observations.length,
        firstId: body.observations[0]!.accountId,
        firstBasedIn: body.observations[0]!.basedIn,
      })
      return new Response(JSON.stringify({ success: true, count: body.observations.length }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const observations = [
      ...Array.from({ length: 28 }, (_, i) => ({
        accountId: `sub-${i}`,
        basedIn: 'Japan',
        granularity: 'country' as const,
      })),
      { accountId: 'sub-0', basedIn: 'Thailand', granularity: 'country' as const },
    ]
    await submitSignalsBatch('obs-client-1', observations)

    expect(batches).toHaveLength(2)
    expect(batches[0]).toEqual({ observerId: 'obs-client-1', count: 25, firstId: 'sub-0', firstBasedIn: 'Thailand' })
    expect(batches[1]).toEqual({ observerId: 'obs-client-1', count: 3, firstId: 'sub-25', firstBasedIn: 'Japan' })
  })
})
