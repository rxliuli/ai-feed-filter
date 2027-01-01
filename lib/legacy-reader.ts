import type { BlockLog } from './db'
import type { SignalCacheEntry } from './signals/types'

export const LEGACY_DB_NAME = 'twitter-filter'

const SIGNAL_CONFIRMED_TTL_MS = 30 * 24 * 60 * 60_000
const SIGNAL_UNCONFIRMED_TTL_MS = 60 * 60_000

/** Filter out expired signal-cache entries before transferring them across contexts. */
export function filterValidLegacySignals(entries: SignalCacheEntry[], now = Date.now()): SignalCacheEntry[] {
  return entries.filter((entry) => {
    const ttl = entry.state === 'confirmed' ? SIGNAL_CONFIRMED_TTL_MS : SIGNAL_UNCONFIRMED_TTL_MS
    return now - entry.cachedAt <= ttl
  })
}

export interface LegacyIdbSnapshot {
  rules: any[]
  kv: Array<{ key: string; value: any }>
  blockLogs: BlockLog[]
  signalCache: SignalCacheEntry[]
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/**
 * Strictly READ-ONLY snapshot of the legacy x.com-origin `twitter-filter` IndexedDB.
 *
 * Guarantees:
 * - Never runs in cross-site iframes (partitioned storage).
 * - Never creates the database if it does not already exist.
 * - Never upgrades or modifies any object store, record, or schema version.
 * - Initiates all read requests synchronously in a single readonly transaction.
 * - Immediately closes the database handle after reading.
 */
export async function readLegacyIdbSnapshot(dbName = LEGACY_DB_NAME): Promise<LegacyIdbSnapshot | null> {
  if (typeof indexedDB === 'undefined') return null

  // Fast path: check if the DB exists without even calling indexedDB.open()
  if (typeof indexedDB.databases === 'function') {
    try {
      const dbs = await indexedDB.databases()
      if (!dbs.some((d) => d.name === dbName)) {
        return null
      }
    } catch {
      // Fall through to open() check below if databases() is restricted
    }
  }

  let db: IDBDatabase | null = null
  try {
    db = await new Promise<IDBDatabase | null>((resolve, reject) => {
      const req = indexedDB.open(dbName)
      let abortedBecauseNew = false

      req.onupgradeneeded = (event) => {
        // If oldVersion === 0, the DB did not exist yet — abort immediately so we
        // NEVER create an empty DB on x.com.
        if (event.oldVersion === 0) {
          abortedBecauseNew = true
          req.transaction?.abort()
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => {
        if (abortedBecauseNew) {
          resolve(null)
        } else {
          reject(req.error)
        }
      }
      req.onblocked = () => reject(new Error('Legacy IndexedDB open blocked'))
    })

    if (!db) return null

    const storeNames = Array.from(db.objectStoreNames)
    const readableStores = ['rules', 'kv', 'block-logs', 'signal-cache'].filter((s) => storeNames.includes(s))
    if (readableStores.length === 0) {
      return { rules: [], kv: [], blockLogs: [], signalCache: [] }
    }

    // Issue ALL readonly requests synchronously in the same tick so the raw IDBTransaction
    // can never auto-commit between awaits (prevents TransactionInactiveError).
    const tx = db.transaction(readableStores, 'readonly')
    const rulesPromise = storeNames.includes('rules')
      ? requestToPromise(tx.objectStore('rules').getAll())
      : Promise.resolve([] as any[])
    const kvKeysPromise = storeNames.includes('kv')
      ? requestToPromise(tx.objectStore('kv').getAllKeys())
      : Promise.resolve([] as IDBValidKey[])
    const kvValsPromise = storeNames.includes('kv')
      ? requestToPromise(tx.objectStore('kv').getAll())
      : Promise.resolve([] as any[])
    const blockLogsPromise = storeNames.includes('block-logs')
      ? requestToPromise(tx.objectStore('block-logs').getAll())
      : Promise.resolve([] as BlockLog[])
    const signalCachePromise = storeNames.includes('signal-cache')
      ? requestToPromise(tx.objectStore('signal-cache').getAll())
      : Promise.resolve([] as SignalCacheEntry[])

    const [rules, kvKeys, kvVals, blockLogs, signalCache] = await Promise.all([
      rulesPromise,
      kvKeysPromise,
      kvValsPromise,
      blockLogsPromise,
      signalCachePromise,
    ])

    return {
      rules,
      kv: kvKeys.map((k, i) => ({ key: String(k), value: kvVals[i] })),
      blockLogs,
      signalCache,
    }
  } finally {
    db?.close()
  }
}
