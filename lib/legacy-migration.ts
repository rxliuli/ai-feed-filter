import type { CustomRule, FilterAction, FilterStats, RuleConfig } from './rules/types'
import type { RateLimitState } from './api/about-account'
import type { SignalCacheEntry } from './signals/types'
import type { LegacyIdbSnapshot } from './legacy-reader'
import type { LegacyMigrationSummary } from './settings'
import { getDB, migrateRuleStorage, SCREEN_NAMES_CHUNK_SIZE, type BlockLog, type ScreenNamesChunk } from './db'
import { getLegacyMigrationSummary, setLegacyMigrated } from './settings'

const SIGNAL_CONFIRMED_TTL_MS = 30 * 24 * 60 * 60_000
const SIGNAL_UNCONFIRMED_TTL_MS = 60 * 60_000

/** Filter out signal-cache entries whose TTL has already expired. */
export function filterValidSignalCache(entries: SignalCacheEntry[], now = Date.now()): SignalCacheEntry[] {
  return entries.filter((entry) => {
    const ttl = entry.state === 'confirmed' ? SIGNAL_CONFIRMED_TTL_MS : SIGNAL_UNCONFIRMED_TTL_MS
    return now - entry.cachedAt <= ttl
  })
}

export interface NormalizedLegacyData {
  rules: CustomRule[]
  ruleConfigs: Record<string, RuleConfig>
  ruleStats: Record<string, { matched: number }>
  stats?: FilterStats
  blockLogs: BlockLog[]
  signalCache: SignalCacheEntry[]
  lastSyncAt?: number
  observerId?: string
  signalConsentAcknowledged?: boolean
  twitterRateLimit?: RateLimitState
}

/**
 * Pure normalization of any legacy x.com IndexedDB snapshot (v1 through v6) into
 * the current v6 extension-origin schema. Never mutates the input snapshot.
 */
export function normalizeLegacySnapshot(snapshot: LegacyIdbSnapshot): NormalizedLegacyData {
  const kv = new Map<string, any>(snapshot.kv.map((entry) => [entry.key, entry.value]))

  let rules: any[] = snapshot.rules.map((r) => ({ ...r }))
  let configs: Record<string, any> = { ...(kv.get('rule-configs') ?? {}) }
  let ruleStats: Record<string, { matched: number }> = { ...(kv.get('rule-stats') ?? {}) }

  // v2: extract configs & stats from legacy monolithic rule objects, drop old preset-* rules
  if (!kv.get('migrated-v2') && rules.length > 0) {
    const nextConfigs: Record<string, any> = {}
    const nextStats: Record<string, { matched: number }> = {}
    const customs: any[] = []

    for (const rule of rules) {
      nextConfigs[rule.id] = {
        enabled: rule.enabled ?? true,
        action: rule.action ?? 'mark',
      }
      if (rule.stats?.matched) {
        nextStats[rule.id] = { matched: rule.stats.matched }
      }
      if (!String(rule.id).startsWith('preset-')) {
        customs.push({
          id: rule.id,
          name: rule.name,
          description: rule.description,
          condition: rule.condition,
          screenNames: rule.screenNames,
          source: rule.source,
        })
      }
    }

    rules = customs
    configs = nextConfigs
    ruleStats = nextStats
  }

  // v4: resolve 'default' action in rule configs to concrete action
  if (!kv.get('migrated-v4')) {
    const settings: any = kv.get('settings') ?? {}
    const resolvedAction: FilterAction =
      settings.defaultAction === 'hide' ? 'hide' : settings.defaultAction === 'block' ? 'block' : 'mark'
    for (const [id, cfg] of Object.entries(configs)) {
      if (cfg?.action === 'default') {
        configs[id] = { ...cfg, action: resolvedAction }
      }
    }
  }

  // v5: clean up orphaned in_list() conditions
  if (!kv.get('migrated-v5')) {
    for (const rule of rules) {
      if (!rule.condition || !rule.condition.includes('in_list(')) continue
      const stripped = rule.condition
        .replace(/in_list\([^)]*\)/g, '')
        .replace(/\|\||&&/g, '')
        .trim()
      if (!stripped) {
        rule.condition = undefined
      }
    }
  }

  // v6: move action from RuleConfig into CustomRule.action, drop RuleConfig.action
  if (!kv.get('migrated-v6')) {
    for (const rule of rules) {
      if (!rule.action) {
        rule.action = configs[rule.id]?.action ?? 'mark'
      }
      if (configs[rule.id]?.action !== undefined) {
        const { action: _, ...rest } = configs[rule.id]
        configs[rule.id] = rest
      }
    }
  }

  const normalizedRules: CustomRule[] = rules.map((rule) => ({
    id: rule.id,
    platform: 'x',
    name: rule.name,
    description: rule.description,
    condition: rule.condition,
    action: (rule.action as FilterAction) ?? 'mark',
    screenNames: rule.screenNames,
    source: rule.source,
  }))

  const normalizedConfigs: Record<string, RuleConfig> = {}
  for (const [id, cfg] of Object.entries(configs)) {
    if (!cfg || typeof cfg !== 'object') continue
    normalizedConfigs[id] = {
      enabled: cfg.enabled ?? true,
      ...(cfg.actionOverride !== undefined ? { actionOverride: cfg.actionOverride } : {}),
    }
  }

  const rawStats = kv.get('stats') as Partial<FilterStats> | undefined
  const stats: FilterStats | undefined = rawStats
    ? {
        totalScanned: rawStats.totalScanned ?? 0,
        totalMarked: rawStats.totalMarked ?? 0,
        totalHidden: rawStats.totalHidden ?? 0,
        totalBlocked: rawStats.totalBlocked ?? 0,
      }
    : undefined

  return {
    rules: normalizedRules,
    ruleConfigs: normalizedConfigs,
    ruleStats,
    stats,
    blockLogs: snapshot.blockLogs ?? [],
    signalCache: snapshot.signalCache ?? [],
    lastSyncAt: typeof kv.get('lastSyncAt') === 'number' ? kv.get('lastSyncAt') : undefined,
    observerId: typeof kv.get('observer-id') === 'string' ? kv.get('observer-id') : undefined,
    signalConsentAcknowledged: kv.get('signal-consent-acknowledged') === true ? true : undefined,
    twitterRateLimit: kv.get('twitter-about-account-rate-limit') as RateLimitState | undefined,
  }
}

/**
 * Non-destructively merges normalized legacy data into the extension-origin IndexedDB.
 * Safe to run even if the extension DB already has newer data (existing records win on conflict).
 */
export async function mergeLegacyDataIntoExtensionDb(
  normalized: NormalizedLegacyData,
): Promise<{ rulesImported: number; blockLogsImported: number; signalCacheImported: number }> {
  await migrateRuleStorage()
  const db = await getDB()

  const tx = db.transaction(['rules', 'kv', 'block-logs', 'signal-cache', 'rule-screen-names'], 'readwrite')
  const rulesStore = tx.objectStore('rules')
  const kvStore = tx.objectStore('kv')
  const blockLogsStore = tx.objectStore('block-logs')
  const signalCacheStore = tx.objectStore('signal-cache')
  const screenNamesStore = tx.objectStore('rule-screen-names')

  // 1. Rules (skip if rule ID already exists in extension DB; split screenNames into chunks)
  let rulesImported = 0
  for (const rule of normalized.rules) {
    const existing = await rulesStore.get(rule.id)
    if (!existing) {
      const { screenNames, ...meta } = rule
      const count = screenNames?.length ?? rule.screenNameCount ?? 0
      await rulesStore.put({
        ...meta,
        ...(count > 0 ? { screenNameCount: count } : {}),
      })
      if (screenNames && screenNames.length > 0) {
        let chunkIndex = 0
        for (let i = 0; i < screenNames.length; i += SCREEN_NAMES_CHUNK_SIZE) {
          await screenNamesStore.put({
            ruleId: rule.id,
            chunkIndex,
            names: screenNames.slice(i, i + SCREEN_NAMES_CHUNK_SIZE),
          } satisfies ScreenNamesChunk)
          chunkIndex++
        }
      }
      rulesImported++
    }
  }

  // 2. Rule configs (existing wins on conflict)
  const existingConfigs: Record<string, RuleConfig> = (await kvStore.get('rule-configs')) ?? {}
  const mergedConfigs: Record<string, RuleConfig> = {
    ...normalized.ruleConfigs,
    ...existingConfigs,
  }
  await kvStore.put(mergedConfigs, 'rule-configs')

  // 3. Rule stats (sum or take max so no counts are lost)
  const existingRuleStats: Record<string, { matched: number }> = (await kvStore.get('rule-stats')) ?? {}
  const mergedRuleStats: Record<string, { matched: number }> = { ...existingRuleStats }
  for (const [id, legacyStat] of Object.entries(normalized.ruleStats)) {
    const current = mergedRuleStats[id]?.matched ?? 0
    const incoming = legacyStat?.matched ?? 0
    if (incoming > 0 && current === 0) {
      mergedRuleStats[id] = { matched: incoming }
    } else if (incoming > 0 && current > 0) {
      mergedRuleStats[id] = { matched: Math.max(current, incoming) }
    }
  }
  await kvStore.put(mergedRuleStats, 'rule-stats')

  // 4. Overall stats
  if (normalized.stats) {
    const existingStats: FilterStats | undefined = await kvStore.get('stats')
    if (!existingStats) {
      await kvStore.put(normalized.stats, 'stats')
    } else {
      await kvStore.put(
        {
          totalScanned: Math.max(existingStats.totalScanned ?? 0, normalized.stats.totalScanned),
          totalMarked: Math.max(existingStats.totalMarked ?? 0, normalized.stats.totalMarked),
          totalHidden: Math.max(existingStats.totalHidden ?? 0, normalized.stats.totalHidden),
          totalBlocked: Math.max(existingStats.totalBlocked ?? 0, normalized.stats.totalBlocked),
        },
        'stats',
      )
    }
  }

  // 5. Metadata KV keys
  if (normalized.lastSyncAt !== undefined && (await kvStore.get('lastSyncAt')) === undefined) {
    await kvStore.put(normalized.lastSyncAt, 'lastSyncAt')
  }
  if (normalized.observerId !== undefined && (await kvStore.get('observer-id')) === undefined) {
    await kvStore.put(normalized.observerId, 'observer-id')
  }
  if (normalized.signalConsentAcknowledged) {
    await kvStore.put(true, 'signal-consent-acknowledged')
  }
  if (normalized.twitterRateLimit && (await kvStore.get('twitter-about-account-rate-limit')) === undefined) {
    await kvStore.put(normalized.twitterRateLimit, 'twitter-about-account-rate-limit')
  }

  // 6. Block logs (skip existing IDs)
  let blockLogsImported = 0
  for (const log of normalized.blockLogs) {
    const existing = await blockLogsStore.get(log.id)
    if (!existing) {
      await blockLogsStore.put(log)
      blockLogsImported++
    }
  }

  // 7. Signal cache (keep newer cachedAt if both exist)
  let signalCacheImported = 0
  if (normalized.signalCache.length > 0) {
    const results = await Promise.all(
      normalized.signalCache.map(async (entry) => {
        const existing = (await signalCacheStore.get(entry.accountId)) as SignalCacheEntry | undefined
        if (!existing || entry.cachedAt > existing.cachedAt) {
          await signalCacheStore.put(entry)
          return 1
        }
        return 0
      }),
    )
    signalCacheImported = results.reduce<number>((sum, n) => sum + n, 0)
  }

  await tx.done

  return { rulesImported, blockLogsImported, signalCacheImported }
}

/**
 * Import a chunk of legacy signal-cache entries into the extension-origin IndexedDB.
 * Used to stream large signal caches (e.g. 20k+ entries) without hitting message-size limits
 * or blocking initial rule loading.
 */
export async function importLegacySignalCacheChunk(entries: SignalCacheEntry[]): Promise<number> {
  const valid = filterValidSignalCache(entries)
  if (valid.length === 0) return 0

  await migrateRuleStorage()
  const db = await getDB()
  const tx = db.transaction('signal-cache', 'readwrite')
  const store = tx.objectStore('signal-cache')

  const results = await Promise.all(
    valid.map(async (entry) => {
      const existing = (await store.get(entry.accountId)) as SignalCacheEntry | undefined
      if (!existing || entry.cachedAt > existing.cachedAt) {
        await store.put(entry)
        return 1
      }
      return 0
    }),
  )
  await tx.done

  const imported = results.reduce<number>((sum, n) => sum + n, 0)
  if (imported > 0) {
    const summary = await getLegacyMigrationSummary()
    if (summary) {
      await setLegacyMigrated({
        ...summary,
        signalCacheCount: summary.signalCacheCount + imported,
      })
    }
  }
  return imported
}

/**
 * Full background import handler: normalizes, merges, and persists migration summary.
 */
export async function importLegacySnapshot(snapshot: LegacyIdbSnapshot | null): Promise<LegacyMigrationSummary> {
  if (!snapshot) {
    const summary: LegacyMigrationSummary = {
      migratedAt: new Date().toISOString(),
      hadLegacyDb: false,
      rulesCount: 0,
      blockLogsCount: 0,
      signalCacheCount: 0,
    }
    await setLegacyMigrated(summary)
    return summary
  }

  const normalized = normalizeLegacySnapshot(snapshot)
  const { rulesImported, blockLogsImported, signalCacheImported } = await mergeLegacyDataIntoExtensionDb(normalized)

  const summary: LegacyMigrationSummary = {
    migratedAt: new Date().toISOString(),
    hadLegacyDb: true,
    rulesCount: rulesImported,
    blockLogsCount: blockLogsImported,
    signalCacheCount: signalCacheImported,
  }
  await setLegacyMigrated(summary)
  return summary
}
