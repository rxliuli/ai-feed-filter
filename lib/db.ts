import { openDB, type IDBPDatabase } from 'idb'
import type { CustomRule, FilterAction, FilterRule, FilterStats, RuleConfig } from './rules/types'
import { isPlatformId, type PlatformId } from './sites/types'
import type { RateLimitState } from './api/about-account'
import type { ResolvedSignal, SignalCacheEntry } from './signals/types'
import { COMPACT_SCREEN_NAMES_THRESHOLD, encodeScreenNameIndex } from './rules/screen-name-index'

// Keep legacy DB name to preserve existing users' data on upgrade
export const DB_NAME = 'twitter-filter'
export const DB_VERSION = 7
export const SCREEN_NAMES_CHUNK_SIZE = 50_000
/** Max screen names to hydrate directly into MAIN-world content script memory per rule */
export const MAX_INLINE_CONTENT_SCREEN_NAMES = 100_000
/** Retention period for persisted local AI classification scores (7 days) */
export const AI_SCORE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface ScreenNamesChunk {
  ruleId: string
  chunkIndex: number
  names: string[]
}

export interface AiScoreCacheEntry {
  /** sha256(normalizedText + "::" + canonicalTopicSpec) */
  key: string
  score: number
  expiresAt: number
}

interface FeedFilterDB {
  rules: { key: string; value: CustomRule }
  kv: { key: string; value: any }
  'signal-cache': { key: string; value: SignalCacheEntry }
  'rule-screen-names': { key: [string, number]; value: ScreenNamesChunk }
  'ai-score-cache': { key: string; value: AiScoreCacheEntry }
}

let dbPromise: Promise<IDBPDatabase<any>> | null = null

export function getDB() {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('rules')) {
          db.createObjectStore('rules', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv')
        }
        if (!db.objectStoreNames.contains('block-logs')) {
          const store = db.createObjectStore('block-logs', { keyPath: 'id' })
          store.createIndex('createdAt', 'createdAt')
        }
        if (!db.objectStoreNames.contains('signal-cache')) {
          db.createObjectStore('signal-cache', { keyPath: 'accountId' })
        }
        if (!db.objectStoreNames.contains('rule-screen-names')) {
          const store = db.createObjectStore('rule-screen-names', { keyPath: ['ruleId', 'chunkIndex'] })
          store.createIndex('by-rule', 'ruleId')
        }
        if (!db.objectStoreNames.contains('ai-score-cache')) {
          const store = db.createObjectStore('ai-score-cache', { keyPath: 'key' })
          store.createIndex('expiresAt', 'expiresAt')
        }
      },
      // Without these, bumping DB_VERSION (e.g. 3->4 for signal-cache) hangs forever
      // for any user who still has a pre-update tab open: that tab's stale connection
      // holds the old version, the new version's upgrade transaction can't start, and
      // openDB()'s promise just never resolves — every caller (getMergedRules, etc.)
      // looks "frozen" with no error. `blocking` fires on the STALE connection telling
      // it a newer version wants in; closing it here lets the upgrade proceed instead
      // of silently waiting on the user to manually close tabs / restart the browser.
      blocking() {
        dbPromise?.then((db) => db.close())
      },
      blocked(currentVersion, blockedVersion) {
        console.warn(
          `[Twitter Filter] IndexedDB upgrade blocked by another open tab (current v${currentVersion}, wants v${blockedVersion}) — close other x.com tabs to unblock`,
        )
      },
      terminated() {
        // Connection force-closed by the browser (e.g. user cleared site data) — reset
        // so the next getDB() call reopens fresh instead of reusing a dead promise.
        dbPromise = null
      },
    })
  }
  return dbPromise
}

// --- KV helpers for rule configs and stats ---

export async function getKvValue(key: string): Promise<any> {
  const db = await getDB()
  return db.get('kv', key)
}

export async function setKvValue(key: string, value: any): Promise<void> {
  const db = await getDB()
  await db.put('kv', value, key)
}

const RULE_CONFIGS_KEY = 'rule-configs'
const RULE_STATS_KEY = 'rule-stats'
const MIGRATION_KEY = 'migrated-v2'
const MIGRATION_V3_KEY = 'migrated-v3'
const MIGRATION_V4_KEY = 'migrated-v4'
const MIGRATION_V5_KEY = 'migrated-v5'
const MIGRATION_V6_KEY = 'migrated-v6'
const MIGRATION_V7_KEY = 'migrated-v7'
const MIGRATION_V8_KEY = 'migrated-v8'

async function getRuleConfigsMap(): Promise<Record<string, RuleConfig>> {
  const db = await getDB()
  return (await db.get('kv', RULE_CONFIGS_KEY)) ?? {}
}

async function saveRuleConfigsMap(map: Record<string, RuleConfig>): Promise<void> {
  const db = await getDB()
  await db.put('kv', map, RULE_CONFIGS_KEY)
}

export async function getRuleStatsMap(): Promise<Record<string, { matched: number }>> {
  const db = await getDB()
  return (await db.get('kv', RULE_STATS_KEY)) ?? {}
}

export async function saveRuleStatsMap(map: Record<string, { matched: number }>): Promise<void> {
  const db = await getDB()
  await db.put('kv', map, RULE_STATS_KEY)
}

// --- Migration ---

export async function migrateRuleStorage(): Promise<void> {
  const db = await getDB()
  // Fast path: 1 single IDB read when already on the latest migration version (v8)
  if (await db.get('kv', MIGRATION_V8_KEY)) {
    return
  }
  const migrated = await db.get('kv', MIGRATION_KEY)
  if (!migrated) {
    // Read all old-format rules from the `rules` store
    const oldRules: any[] = await db.getAll('rules')
    if (oldRules.length === 0) {
      // Fresh install — no old data to migrate, just set flag
      await db.put('kv', true, MIGRATION_KEY)
    } else {
      const configs: Record<string, any> = {}
      const statsMap: Record<string, { matched: number }> = {}
      const customs: any[] = []

      for (const rule of oldRules) {
        // Extract config (legacy format with `action` — will be migrated to CustomRule in v6)
        configs[rule.id] = {
          enabled: rule.enabled ?? true,
          action: rule.action ?? 'mark',
        }

        // Extract stats
        if (rule.stats?.matched) {
          statsMap[rule.id] = { matched: rule.stats.matched }
        }

        // Skip old preset rules during migration
        if (!rule.id.startsWith('preset-')) {
          customs.push({
            id: rule.id,
            name: rule.name,
            description: rule.description,
            condition: rule.condition,
          })
        }
      }

      // Single transaction: clear old rules, write customs, write configs/stats, set flag
      const tx = db.transaction(['rules', 'kv'], 'readwrite')
      const rulesStore = tx.objectStore('rules')
      const kvStore = tx.objectStore('kv')

      await rulesStore.clear()
      for (const custom of customs) {
        await rulesStore.put(custom)
      }
      await kvStore.put(configs, RULE_CONFIGS_KEY)
      await kvStore.put(statsMap, RULE_STATS_KEY)
      await kvStore.put(true, MIGRATION_KEY)

      await tx.done
    }
  }

  // v3: drop old list data
  await migrateV3()
  // v4: resolve 'default' action to concrete action, remove defaultAction/skipFollowing from settings
  await migrateV4()
  // v5: clean up orphaned in_list() conditions (list data deleted in v3)
  await migrateV5()
  // v6: move action from RuleConfig into CustomRule, rename RuleConfig.action to actionOverride
  await migrateV6()
  // v7: split inline rule.screenNames into chunked `rule-screen-names` store
  await migrateV7()
  // v8: backfill required `platform` field on legacy rules (defaults to 'x')
  await migrateV8()
}

/** v3 migration: drop old list data (lists stored user IDs, not screen_names — cannot auto-convert) */
async function migrateV3(): Promise<void> {
  const db = await getDB()
  const migrated = await db.get('kv', MIGRATION_V3_KEY)
  if (migrated) return

  const tx = db.transaction('kv', 'readwrite')
  const store = tx.objectStore('kv')

  // Delete lists metadata and all list data entries
  const listsMeta: Array<{ name: string }> = (await store.get('lists-meta')) ?? []
  for (const m of listsMeta) {
    await store.delete(`list:${m.name}`)
  }
  await store.delete('lists-meta')
  await store.put(true, MIGRATION_V3_KEY)

  await tx.done
}

/** v4 migration: resolve 'default' action in rule configs to concrete action, clean up settings */
async function migrateV4(): Promise<void> {
  const db = await getDB()
  const migrated = await db.get('kv', MIGRATION_V4_KEY)
  if (migrated) return

  const tx = db.transaction('kv', 'readwrite')
  const store = tx.objectStore('kv')

  // Read current settings to get the defaultAction value before removing it
  const settings: any = (await store.get('settings')) ?? {}
  const resolvedAction =
    settings.defaultAction === 'hide' ? 'hide' : settings.defaultAction === 'block' ? 'block' : 'mark'

  // Resolve 'default' action in all rule configs (legacy format with `action` field)
  const configs: Record<string, any> = (await store.get(RULE_CONFIGS_KEY)) ?? {}
  let changed = false
  for (const [id, cfg] of Object.entries(configs)) {
    if (cfg.action === 'default') {
      configs[id] = { ...cfg, action: resolvedAction }
      changed = true
    }
  }
  if (changed) {
    await store.put(configs, RULE_CONFIGS_KEY)
  }

  await store.put(true, MIGRATION_V4_KEY)
  await tx.done
}

/** v5 migration: clean up orphaned in_list() conditions (list data was deleted in v3) */
async function migrateV5(): Promise<void> {
  const db = await getDB()
  const migrated = await db.get('kv', MIGRATION_V5_KEY)
  if (migrated) return

  const tx = db.transaction(['rules', 'kv'], 'readwrite')
  const rulesStore = tx.objectStore('rules')
  const kvStore = tx.objectStore('kv')

  const rules: any[] = await rulesStore.getAll()
  for (const rule of rules) {
    if (!rule.condition || !rule.condition.includes('in_list(')) continue
    // Strip all in_list(...) calls, then strip logical operators and whitespace
    const stripped = rule.condition
      .replace(/in_list\([^)]*\)/g, '')
      .replace(/\|\||&&/g, '')
      .trim()
    if (!stripped) {
      rule.condition = undefined
      await rulesStore.put(rule)
    }
  }

  await kvStore.put(true, MIGRATION_V5_KEY)
  await tx.done
}

/** v6 migration: move action from RuleConfig into CustomRule.action, drop RuleConfig.action */
async function migrateV6(): Promise<void> {
  const db = await getDB()
  const migrated = await db.get('kv', MIGRATION_V6_KEY)
  if (migrated) return

  const tx = db.transaction(['rules', 'kv'], 'readwrite')
  const rulesStore = tx.objectStore('rules')
  const kvStore = tx.objectStore('kv')

  const rules: any[] = await rulesStore.getAll()
  const configs: Record<string, any> = (await kvStore.get(RULE_CONFIGS_KEY)) ?? {}

  for (const rule of rules) {
    // Copy action from config into CustomRule (default 'mark')
    if (!rule.action) {
      rule.action = configs[rule.id]?.action ?? 'mark'
      await rulesStore.put(rule)
    }
    // Remove old `action` from config, keep only `enabled`
    if (configs[rule.id]?.action !== undefined) {
      const { action: _, ...rest } = configs[rule.id]
      configs[rule.id] = rest
    }
  }

  await kvStore.put(configs, RULE_CONFIGS_KEY)
  await kvStore.put(true, MIGRATION_V6_KEY)
  await tx.done
}

/** v7 migration: move inline rule.screenNames into separate chunked `rule-screen-names` store */
async function migrateV7(): Promise<void> {
  const db = await getDB()
  const migrated = await db.get('kv', MIGRATION_V7_KEY)
  if (migrated) return

  const rules: any[] = await db.getAll('rules')
  for (const rule of rules) {
    if (Array.isArray(rule.screenNames)) {
      const names: string[] = rule.screenNames
      await writeScreenNamesChunks(db, rule.id, names)
      const { screenNames: _, ...meta } = rule
      await db.put('rules', {
        ...meta,
        ...(names.length > 0 ? { screenNameCount: names.length } : {}),
      })
    }
  }
  await db.put('kv', true, MIGRATION_V7_KEY)
}

/** v8 migration: backfill required `platform` field on all existing rules (defaults to 'x') */
async function migrateV8(): Promise<void> {
  const db = await getDB()
  const migrated = await db.get('kv', MIGRATION_V8_KEY)
  if (migrated) return

  const tx = db.transaction(['rules', 'kv'], 'readwrite')
  const rulesStore = tx.objectStore('rules')
  const kvStore = tx.objectStore('kv')

  const rules: any[] = await rulesStore.getAll()
  for (const rule of rules) {
    if (!isPlatformId(rule.platform)) {
      await rulesStore.put({ ...rule, platform: 'x' })
    }
  }

  await kvStore.put(true, MIGRATION_V8_KEY)
  await tx.done
}

function stripScreenNames(rule: CustomRule, explicitCount?: number): CustomRule {
  const { screenNames, ...rest } = rule
  const count = explicitCount ?? screenNames?.length ?? rest.screenNameCount ?? 0
  return {
    ...rest,
    ...(count > 0 ? { screenNameCount: count } : { screenNameCount: undefined }),
  }
}

/**
 * In-memory cache of compact 64-bit Base64 screenName indexes keyed by ruleId.
 * Avoids re-reading multi-chunk IDB records and re-hashing on every new tab load.
 */
const screenNameIndexCache = new Map<string, { count: number; base64: string }>()
const screenNameIndexKey = (ruleId: string) => `sn-index:${ruleId}`

function invalidateScreenNameIndexCache(ruleId: string): void {
  screenNameIndexCache.delete(ruleId)
}

async function deleteChunksInDb(db: IDBPDatabase<any>, ruleId: string): Promise<void> {
  invalidateScreenNameIndexCache(ruleId)
  const tx = db.transaction(['rule-screen-names', 'kv'], 'readwrite')
  const store = tx.objectStore('rule-screen-names')
  const index = store.index('by-rule')
  let cursor = await index.openKeyCursor(IDBKeyRange.only(ruleId))
  while (cursor) {
    await store.delete(cursor.primaryKey)
    cursor = await cursor.continue()
  }
  await tx.objectStore('kv').delete(screenNameIndexKey(ruleId))
  await tx.done
}

async function writeScreenNamesChunks(db: IDBPDatabase<any>, ruleId: string, names: string[]): Promise<void> {
  invalidateScreenNameIndexCache(ruleId)
  // Single readwrite transaction: delete old chunks + stale index + write all new chunks atomically
  const tx = db.transaction(['rule-screen-names', 'kv'], 'readwrite')
  const store = tx.objectStore('rule-screen-names')
  const index = store.index('by-rule')
  let cursor = await index.openKeyCursor(IDBKeyRange.only(ruleId))
  while (cursor) {
    await store.delete(cursor.primaryKey)
    cursor = await cursor.continue()
  }
  await tx.objectStore('kv').delete(screenNameIndexKey(ruleId))
  let chunkIndex = 0
  for (let i = 0; i < names.length; i += SCREEN_NAMES_CHUNK_SIZE) {
    const slice = names.slice(i, i + SCREEN_NAMES_CHUNK_SIZE)
    await store.put({ ruleId, chunkIndex, names: slice } satisfies ScreenNamesChunk)
    chunkIndex++
  }
  await tx.done
}

// --- Screen names cold storage helpers ---

export async function getRuleScreenNames(ruleId: string): Promise<string[]> {
  const db = await getDB()
  const chunks = (await db.getAllFromIndex('rule-screen-names', 'by-rule', ruleId)) as ScreenNamesChunk[]
  if (chunks.length === 0) return []
  chunks.sort((a, b) => a.chunkIndex - b.chunkIndex)
  if (chunks.length === 1) return chunks[0]!.names
  const result: string[] = []
  for (const chunk of chunks) {
    for (const name of chunk.names) {
      result.push(name)
    }
  }
  return result
}

export async function forEachRuleScreenNameChunk(
  ruleId: string,
  fn: (names: string[], chunkIndex: number) => void | Promise<void>,
): Promise<void> {
  const db = await getDB()
  const keys = (await db.getAllKeysFromIndex('rule-screen-names', 'by-rule', ruleId)) as Array<[string, number]>
  keys.sort((a, b) => a[1] - b[1])
  for (const key of keys) {
    const chunk = (await db.get('rule-screen-names', key)) as ScreenNamesChunk | undefined
    if (chunk) {
      await fn(chunk.names, chunk.chunkIndex)
    }
  }
}

export async function replaceRuleScreenNames(ruleId: string, names: string[]): Promise<number> {
  const db = await getDB()
  await writeScreenNamesChunks(db, ruleId, names)
  const existing = (await db.get('rules', ruleId)) as CustomRule | undefined
  if (existing) {
    await db.put('rules', stripScreenNames(existing, names.length))
  }
  return names.length
}

export async function deleteRuleScreenNames(ruleId: string): Promise<void> {
  const db = await getDB()
  await deleteChunksInDb(db, ruleId)
}

/**
 * Stream-import a rule and its chunked screen names without holding all screen names in memory.
 */
export async function streamImportRule(
  rule: CustomRule,
  config: RuleConfig,
  producer: (writeChunk: (chunkIndex: number, names: string[]) => Promise<void>) => Promise<void>,
  knownCount?: number,
): Promise<number> {
  const db = await getDB()
  await deleteChunksInDb(db, rule.id)
  let totalCount = 0
  await producer(async (chunkIndex, names) => {
    if (names.length === 0) return
    await db.put('rule-screen-names', { ruleId: rule.id, chunkIndex, names } satisfies ScreenNamesChunk)
    totalCount += names.length
  })
  const finalCount = knownCount ?? totalCount
  await db.put('rules', stripScreenNames(rule, finalCount))
  const configs = await getRuleConfigsMap()
  configs[rule.id] = config
  await saveRuleConfigsMap(configs)
  return finalCount
}

// --- Merged rules (metadata-only, fast even with multi-million screenName rules) ---

export async function getMergedRules(): Promise<FilterRule[]> {
  const db = await getDB()
  const [customs, configs, statsMap] = await Promise.all([
    db.getAll('rules') as Promise<CustomRule[]>,
    getRuleConfigsMap(),
    getRuleStatsMap(),
  ])

  const rules: FilterRule[] = []

  for (const custom of customs) {
    const cfg = configs[custom.id]
    const defaultAction = custom.action ?? 'mark'
    const count = custom.screenNameCount ?? custom.screenNames?.length ?? 0
    rules.push({
      id: custom.id,
      platform: custom.platform,
      name: custom.name,
      description: custom.description,
      condition: custom.condition,
      screenNameCount: count > 0 ? count : undefined,
      enabled: cfg?.enabled ?? true,
      action: cfg?.actionOverride ?? defaultAction,
      defaultAction,
      actionOverride: cfg?.actionOverride,
      stats: statsMap[custom.id] ?? { matched: 0 },
      source: custom.source,
    })
  }

  return rules
}

/**
 * Hydrates screenNames for enabled rules for fast synchronous matching in content scripts:
 * - Small lists (<= COMPACT_SCREEN_NAMES_THRESHOLD): inline `screenNames: string[]`
 * - Large lists (> COMPACT_SCREEN_NAMES_THRESHOLD, including 100k–253k+ lists):
 *   compact Base64 64-bit hash index (`screenNameIndex`), cached in background memory.
 */
export async function getActiveRulesForContentScript(platform?: PlatformId): Promise<FilterRule[]> {
  const allRules = await getMergedRules()
  const rules = platform ? allRules.filter((r) => r.platform === platform) : allRules
  await Promise.all(
    rules.map(async (rule) => {
      if (!rule.enabled) return
      const count = rule.screenNameCount ?? 0
      if (count <= 0) return
      if (count <= COMPACT_SCREEN_NAMES_THRESHOLD) {
        rule.screenNames = await getRuleScreenNames(rule.id)
        return
      }
      const cached = screenNameIndexCache.get(rule.id)
      if (cached && cached.count === count) {
        rule.screenNameIndex = cached.base64
        return
      }
      // Check persisted compact index in IDB `kv` (survives MV3 Service Worker idle sleep)
      const db = await getDB()
      const persisted = (await db.get('kv', screenNameIndexKey(rule.id))) as
        | { count: number; base64: string }
        | undefined
      if (persisted && persisted.count === count && persisted.base64) {
        screenNameIndexCache.set(rule.id, persisted)
        rule.screenNameIndex = persisted.base64
        return
      }
      const names = await getRuleScreenNames(rule.id)
      if (names.length > 0) {
        const base64 = encodeScreenNameIndex(names)
        const entry = { count, base64 }
        screenNameIndexCache.set(rule.id, entry)
        db.put('kv', entry, screenNameIndexKey(rule.id)).catch(() => {})
        rule.screenNameIndex = base64
      }
    }),
  )
  return rules
}

// --- Custom rule CRUD ---

export async function getCustomRule(id: string): Promise<CustomRule | undefined> {
  const db = await getDB()
  return (await db.get('rules', id)) as CustomRule | undefined
}

export async function addCustomRule(rule: CustomRule, config: RuleConfig): Promise<void> {
  const db = await getDB()
  const names = rule.screenNames
  if (names !== undefined) {
    await writeScreenNamesChunks(db, rule.id, names)
  }
  await db.put('rules', stripScreenNames(rule))
  const configs = await getRuleConfigsMap()
  configs[rule.id] = config
  await saveRuleConfigsMap(configs)
}

export async function updateCustomRule(rule: CustomRule): Promise<void> {
  const db = await getDB()
  if (rule.screenNames !== undefined) {
    await writeScreenNamesChunks(db, rule.id, rule.screenNames)
  }
  await db.put('rules', stripScreenNames(rule))
}

export async function deleteCustomRule(id: string): Promise<void> {
  const db = await getDB()
  await Promise.all([db.delete('rules', id), deleteChunksInDb(db, id)])

  // Clean up config and stats
  const [configs, statsMap] = await Promise.all([getRuleConfigsMap(), getRuleStatsMap()])
  delete configs[id]
  delete statsMap[id]
  await Promise.all([saveRuleConfigsMap(configs), saveRuleStatsMap(statsMap)])
}

// --- Rule config ---

export async function setRuleConfig(id: string, patch: Partial<RuleConfig>): Promise<void> {
  const configs = await getRuleConfigsMap()
  configs[id] = { ...configs[id], ...patch } as RuleConfig
  await saveRuleConfigsMap(configs)
}

// --- Stats ---

const STATS_KEY = 'stats'
const DAILY_STATS_KEY = 'daily-stats'
const PLATFORM_STATS_KEY = 'platform-stats'
const DAILY_STATS_RETENTION_DAYS = 30

export interface DailyStat {
  scanned: number
  marked: number
  hidden: number
  blocked: number
}

const defaultStats: FilterStats = {
  totalScanned: 0,
  totalMarked: 0,
  totalHidden: 0,
  totalBlocked: 0,
}

function toLocalDateKey(date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export async function getStats(): Promise<FilterStats> {
  const db = await getDB()
  return { ...defaultStats, ...((await db.get('kv', STATS_KEY)) as FilterStats | undefined) }
}

export async function updateStats(stats: FilterStats): Promise<void> {
  const db = await getDB()
  await db.put('kv', stats, STATS_KEY)
}

export async function resetAllStats(): Promise<void> {
  const db = await getDB()
  const tx = db.transaction('kv', 'readwrite')
  const store = tx.objectStore('kv')
  await Promise.all([
    store.put({ ...defaultStats }, STATS_KEY),
    store.put({}, DAILY_STATS_KEY),
    store.put({}, PLATFORM_STATS_KEY),
    store.put({}, RULE_STATS_KEY),
  ])
  await tx.done
}

export async function getPlatformStats(): Promise<Partial<Record<PlatformId, FilterStats>>> {
  const db = await getDB()
  return ((await db.get('kv', PLATFORM_STATS_KEY)) as Partial<Record<PlatformId, FilterStats>> | undefined) ?? {}
}

export async function getDailyStats(): Promise<Record<string, DailyStat>> {
  const db = await getDB()
  return ((await db.get('kv', DAILY_STATS_KEY)) as Record<string, DailyStat> | undefined) ?? {}
}

/**
 * Atomically increments global stats, daily stats, per-platform stats, and per-rule match counts.
 * Safe for concurrent updates from multiple tabs / platforms.
 */
export async function incrementSiteStats(
  platform: PlatformId,
  delta: Partial<DailyStat>,
  ruleDeltas: Record<string, number> = {},
): Promise<void> {
  const dScanned = Math.max(0, delta.scanned ?? 0)
  const dMarked = Math.max(0, delta.marked ?? 0)
  const dHidden = Math.max(0, delta.hidden ?? 0)
  const dBlocked = Math.max(0, delta.blocked ?? 0)
  const hasRuleDeltas = Object.values(ruleDeltas).some((v) => v > 0)
  if (dScanned === 0 && dMarked === 0 && dHidden === 0 && dBlocked === 0 && !hasRuleDeltas) return

  const db = await getDB()
  const tx = db.transaction('kv', 'readwrite')
  const store = tx.objectStore('kv')

  if (dScanned > 0 || dMarked > 0 || dHidden > 0 || dBlocked > 0) {
    const prev: FilterStats = { ...defaultStats, ...((await store.get(STATS_KEY)) as FilterStats | undefined) }
    await store.put(
      {
        totalScanned: prev.totalScanned + dScanned,
        totalMarked: prev.totalMarked + dMarked,
        totalHidden: prev.totalHidden + dHidden,
        totalBlocked: prev.totalBlocked + dBlocked,
      } satisfies FilterStats,
      STATS_KEY,
    )

    const daily: Record<string, DailyStat> = ((await store.get(DAILY_STATS_KEY)) as Record<string, DailyStat>) ?? {}
    const todayKey = toLocalDateKey()
    const current = daily[todayKey] ?? { scanned: 0, marked: 0, hidden: 0, blocked: 0 }
    daily[todayKey] = {
      scanned: current.scanned + dScanned,
      marked: current.marked + dMarked,
      hidden: current.hidden + dHidden,
      blocked: current.blocked + dBlocked,
    }
    const cutoffDate = new Date()
    cutoffDate.setDate(cutoffDate.getDate() - DAILY_STATS_RETENTION_DAYS)
    const cutoffKey = toLocalDateKey(cutoffDate)
    for (const key of Object.keys(daily)) {
      if (key < cutoffKey) delete daily[key]
    }
    await store.put(daily, DAILY_STATS_KEY)

    const platformStats: Partial<Record<PlatformId, FilterStats>> =
      ((await store.get(PLATFORM_STATS_KEY)) as Partial<Record<PlatformId, FilterStats>> | undefined) ?? {}
    const curP = platformStats[platform] ?? { ...defaultStats }
    platformStats[platform] = {
      totalScanned: curP.totalScanned + dScanned,
      totalMarked: curP.totalMarked + dMarked,
      totalHidden: curP.totalHidden + dHidden,
      totalBlocked: curP.totalBlocked + dBlocked,
    }
    await store.put(platformStats, PLATFORM_STATS_KEY)
  }

  if (hasRuleDeltas) {
    const statsMap: Record<string, { matched: number }> =
      ((await store.get(RULE_STATS_KEY)) as Record<string, { matched: number }> | undefined) ?? {}
    for (const [ruleId, count] of Object.entries(ruleDeltas)) {
      if (count <= 0) continue
      statsMap[ruleId] = { matched: (statsMap[ruleId]?.matched ?? 0) + count }
    }
    await store.put(statsMap, RULE_STATS_KEY)
  }

  await tx.done
}

// --- Subscribed / Published rule helpers ---

export async function getSubscribedRemoteIds(): Promise<Set<string>> {
  const db = await getDB()
  const customs = (await db.getAll('rules')) as CustomRule[]
  const ids = new Set<string>()
  for (const c of customs) {
    if (c.source?.remoteId && (c.source.type === 'subscribed' || c.source.type === 'published')) {
      ids.add(c.source.remoteId)
    }
  }
  return ids
}

export async function addSubscribedRule(rule: CustomRule, config: RuleConfig): Promise<void> {
  await addCustomRule(rule, config)
}

export async function updateRuleFromRemote(
  remoteId: string,
  patch: {
    platform?: PlatformId
    name?: string
    description?: string
    action?: FilterAction
    condition?: string
    screenNames?: string[]
    updatedAt?: string
    authorScreenName?: string
    authorName?: string | null
  },
): Promise<void> {
  const db = await getDB()
  const customs = (await db.getAll('rules')) as CustomRule[]
  const existing = customs.find((c) => c.source?.remoteId === remoteId)
  if (!existing) return

  if (patch.screenNames !== undefined) {
    await writeScreenNamesChunks(db, existing.id, patch.screenNames)
  }

  const updated: CustomRule = stripScreenNames(
    {
      ...existing,
      ...(patch.platform !== undefined && { platform: patch.platform }),
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.action !== undefined && { action: patch.action }),
      ...(patch.condition !== undefined && { condition: patch.condition }),
      source: {
        ...existing.source!,
        updatedAt: patch.updatedAt ?? existing.source!.updatedAt,
        ...(patch.authorScreenName !== undefined && { authorScreenName: patch.authorScreenName }),
        ...(patch.authorName !== undefined && { authorName: patch.authorName ?? undefined }),
      },
    },
    patch.screenNames !== undefined ? patch.screenNames.length : existing.screenNameCount,
  )
  await db.put('rules', updated)
}

export async function convertToLocal(remoteId: string): Promise<void> {
  const db = await getDB()
  const customs = (await db.getAll('rules')) as CustomRule[]
  const existing = customs.find((c) => c.source?.remoteId === remoteId)
  if (!existing) return
  const updated: CustomRule = { ...existing, source: { type: 'local' } }
  await db.put('rules', updated)
}

export async function markAsPublished(
  localId: string,
  remoteId: string,
  updatedAt: string,
  authorScreenName?: string,
  authorName?: string | null,
): Promise<void> {
  const db = await getDB()
  const existing = (await db.get('rules', localId)) as CustomRule | undefined
  if (!existing) return
  const resolvedAuthor = authorScreenName !== undefined ? authorScreenName : existing.source?.authorScreenName
  const resolvedAuthorName = authorName !== undefined ? (authorName ?? undefined) : existing.source?.authorName
  const updated: CustomRule = {
    ...existing,
    source: {
      type: 'published',
      remoteId,
      updatedAt,
      ...(resolvedAuthor ? { authorScreenName: resolvedAuthor } : {}),
      ...(resolvedAuthorName ? { authorName: resolvedAuthorName } : {}),
    },
  }
  await db.put('rules', updated)
}

/**
 * Demotes local `published` rules to `subscribed` (preserving `remoteId`,
 * `updatedAt`, `authorScreenName`, `enabled`, `stats`, and chunked screenNames).
 * When `keepRemoteIds` is provided, only `published` rules whose `remoteId`
 * is NOT in `keepRemoteIds` are demoted (used on account switch).
 */
export async function demotePublishedToSubscribed(keepRemoteIds?: Set<string>): Promise<number> {
  const db = await getDB()
  const customs = (await db.getAll('rules')) as CustomRule[]
  const toDemote = customs.filter(
    (c) =>
      c.source?.type === 'published' && (!keepRemoteIds || !c.source.remoteId || !keepRemoteIds.has(c.source.remoteId)),
  )
  if (toDemote.length === 0) return 0
  const tx = db.transaction('rules', 'readwrite')
  for (const rule of toDemote) {
    const updated: CustomRule = {
      ...rule,
      source: {
        ...rule.source!,
        type: 'subscribed',
      },
    }
    await tx.store.put(updated)
  }
  await tx.done
  return toDemote.length
}

// --- Block logs ---

export interface BlockLog {
  id: string
  username: string
  userId: string
  displayName: string
  ruleName: string
  ruleId: string
  tweetId: string
  createdAt: string // ISO 8601
}

export async function addBlockLog(log: BlockLog): Promise<void> {
  const db = await getDB()
  await db.add('block-logs', log)
}

/** Get block logs in reverse chronological order */
export async function getBlockLogs(): Promise<BlockLog[]> {
  const db = await getDB()
  const all = await db.getAllFromIndex('block-logs', 'createdAt')
  return all.reverse()
}

/** Delete block logs older than the given number of days */
export async function cleanupBlockLogs(days: number): Promise<void> {
  const db = await getDB()
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
  const tx = db.transaction('block-logs', 'readwrite')
  const index = tx.store.index('createdAt')
  let cursor = await index.openCursor(IDBKeyRange.upperBound(cutoff, true))
  while (cursor) {
    await cursor.delete()
    cursor = await cursor.continue()
  }
  await tx.done
}

export async function findRuleByRemoteId(remoteId: string): Promise<CustomRule | undefined> {
  const db = await getDB()
  const customs = (await db.getAll('rules')) as CustomRule[]
  return customs.find((c) => c.source?.remoteId === remoteId)
}

// --- Community signal cache ---

/** Long TTL for confirmed values — the underlying data drifts slowly (travel/relocation). */
const SIGNAL_CONFIRMED_TTL_MS = 30 * 24 * 60 * 60_000
/** Short TTL for "server had nothing yet" — avoids re-hitting the server on every re-render
 * of the same still-unresolved account, while still retrying periodically. */
const SIGNAL_UNCONFIRMED_TTL_MS = 60 * 60_000

/** Returns the cached signal, or undefined if there's no entry or it's past its TTL
 * (both cases mean "treat as never checked" to the caller). */
export async function getSignalCacheEntry(accountId: string): Promise<SignalCacheEntry | undefined> {
  const db = await getDB()
  const entry = await db.get('signal-cache', accountId)
  if (!entry) return undefined
  const ttl = entry.state === 'confirmed' ? SIGNAL_CONFIRMED_TTL_MS : SIGNAL_UNCONFIRMED_TTL_MS
  if (Date.now() - entry.cachedAt > ttl) return undefined
  return entry
}

export async function getSignalCacheEntries(accountIds: string[]): Promise<Record<string, SignalCacheEntry>> {
  const uniqueIds = Array.from(new Set(accountIds.filter(Boolean)))
  if (uniqueIds.length === 0) return {}
  const db = await getDB()
  const tx = db.transaction('signal-cache', 'readonly')
  const store = tx.objectStore('signal-cache')
  const now = Date.now()
  const rows = await Promise.all(uniqueIds.map((id) => store.get(id)))
  await tx.done
  const out: Record<string, SignalCacheEntry> = {}
  for (let i = 0; i < uniqueIds.length; i++) {
    const entry = rows[i]
    if (!entry) continue
    const ttl = entry.state === 'confirmed' ? SIGNAL_CONFIRMED_TTL_MS : SIGNAL_UNCONFIRMED_TTL_MS
    if (now - entry.cachedAt > ttl) continue
    out[uniqueIds[i]!] = entry
  }
  return out
}

export type SignalCacheWriteItem =
  | { accountId: string; state: 'confirmed'; signal: ResolvedSignal }
  | { accountId: string; state: 'unconfirmed' }

export async function setSignalCacheBatch(entries: SignalCacheWriteItem[]): Promise<void> {
  if (entries.length === 0) return
  const db = await getDB()
  const tx = db.transaction('signal-cache', 'readwrite')
  const store = tx.objectStore('signal-cache')
  const cachedAt = Date.now()
  for (const item of entries) {
    if (item.state === 'confirmed') {
      store.put({ accountId: item.accountId, state: 'confirmed', signal: item.signal, cachedAt })
    } else {
      store.put({ accountId: item.accountId, state: 'unconfirmed', cachedAt })
    }
  }
  await tx.done
}

export async function setConfirmedSignal(accountId: string, signal: ResolvedSignal): Promise<void> {
  const db = await getDB()
  await db.put('signal-cache', { accountId, state: 'confirmed', signal, cachedAt: Date.now() })
}

export async function setUnconfirmedSignal(accountId: string): Promise<void> {
  const db = await getDB()
  await db.put('signal-cache', { accountId, state: 'unconfirmed', cachedAt: Date.now() })
}

// --- Twitter AboutAccountQuery rate-limit state (persisted so it survives service-worker
// restarts) and the anonymous per-install observer id used when submitting to filter-server ---

const TWITTER_RATE_LIMIT_KEY = 'twitter-about-account-rate-limit'
const OBSERVER_ID_KEY = 'observer-id'
const SIGNAL_CONSENT_KEY = 'signal-consent-acknowledged'

/** Whether the user has ever acknowledged the one-time community signal disclosure —
 * see lib/signals/consent.ts. Never re-shown once true. */
export async function getSignalConsentAcknowledged(): Promise<boolean> {
  const db = await getDB()
  return !!(await db.get('kv', SIGNAL_CONSENT_KEY))
}

export async function setSignalConsentAcknowledged(): Promise<void> {
  const db = await getDB()
  await db.put('kv', true, SIGNAL_CONSENT_KEY)
}

export async function getTwitterRateLimitState(): Promise<RateLimitState | undefined> {
  const db = await getDB()
  return db.get('kv', TWITTER_RATE_LIMIT_KEY)
}

export async function setTwitterRateLimitState(state: RateLimitState): Promise<void> {
  const db = await getDB()
  await db.put('kv', state, TWITTER_RATE_LIMIT_KEY)
}

/** Anonymous, not tied to login/email — see design doc "Observer Identity & Sybil Resistance". */
export async function getObserverId(): Promise<string> {
  const db = await getDB()
  const existing = await db.get('kv', OBSERVER_ID_KEY)
  if (existing) return existing
  const id = crypto.randomUUID()
  await db.put('kv', id, OBSERVER_ID_KEY)
  return id
}

// --- Persisted AI classification score cache (IndexedDB, 7-day TTL) ---
// Keyed by sha256(normalizedText + "::" + canonicalTopicSpec) so toggling an unrelated topic
// never invalidates existing cached topic scores, and duplicate tweet texts share cache entries.

export async function getAiScoreCacheByKeys(keys: string[], now: number = Date.now()): Promise<Map<string, number>> {
  const hits = new Map<string, number>()
  if (keys.length === 0) return hits

  const uniqueKeys = Array.from(new Set(keys))
  const db = await getDB()
  const tx = db.transaction('ai-score-cache', 'readonly')
  const store = tx.objectStore('ai-score-cache')
  const rows = await Promise.all(uniqueKeys.map((k) => store.get(k) as Promise<AiScoreCacheEntry | undefined>))
  await tx.done

  for (let i = 0; i < uniqueKeys.length; i++) {
    const row = rows[i]
    if (row && typeof row.score === 'number' && Number.isFinite(row.score) && row.expiresAt > now) {
      hits.set(uniqueKeys[i]!, row.score)
    }
  }
  return hits
}

export async function putAiScoreCacheEntries(
  entries: Array<{ key: string; score: number }>,
  ttlMs: number = AI_SCORE_CACHE_TTL_MS,
  now: number = Date.now(),
): Promise<void> {
  if (entries.length === 0) return

  const db = await getDB()
  const tx = db.transaction('ai-score-cache', 'readwrite')
  const store = tx.objectStore('ai-score-cache')
  const expiresAt = now + ttlMs
  await Promise.all(
    entries.map(({ key, score }) =>
      store.put({
        key,
        score,
        expiresAt,
      } satisfies AiScoreCacheEntry),
    ),
  )
  await tx.done
}

/** Delete all expired AI score cache entries using the expiresAt index. */
export async function cleanupExpiredAiScoreCache(now: number = Date.now()): Promise<number> {
  const db = await getDB()
  const tx = db.transaction('ai-score-cache', 'readwrite')
  const index = tx.objectStore('ai-score-cache').index('expiresAt')
  const range = IDBKeyRange.upperBound(now)
  let deleted = 0
  let cursor = await index.openCursor(range)
  while (cursor) {
    await cursor.delete()
    deleted++
    cursor = await cursor.continue()
  }
  await tx.done
  return deleted
}

export async function clearAiScoreCache(): Promise<void> {
  const db = await getDB()
  await db.clear('ai-score-cache')
}
