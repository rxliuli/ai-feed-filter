import { ACTIVE_PLATFORMS, type ActivePlatformId, type PlatformId } from './sites/types'

export interface CachedTwitterAccount {
  screenName?: string
  createdAt?: string
  followersCount?: number
  updatedAt: number
}

export interface LegacyMigrationSummary {
  migratedAt: string
  hadLegacyDb: boolean
  rulesCount: number
  blockLogsCount: number
  signalCacheCount: number
}

const FILTER_ENABLED_KEY = 'filter-enabled'
const ENABLED_PLATFORMS_KEY = 'enabled-platforms'
const LEGACY_MIGRATED_KEY = 'legacy-idb-migrated'
const LEGACY_MIGRATION_SUMMARY_KEY = 'legacy-idb-migration-summary'
const TWITTER_ACCOUNT_KEY = 'twitter-account-snapshot'

export async function getFilterEnabled(): Promise<boolean> {
  const result = await browser.storage.local.get(FILTER_ENABLED_KEY)
  return result[FILTER_ENABLED_KEY] !== false
}

export async function setFilterEnabled(enabled: boolean): Promise<void> {
  await browser.storage.local.set({ [FILTER_ENABLED_KEY]: enabled })
}

export async function getEnabledPlatforms(): Promise<Record<ActivePlatformId, boolean>> {
  const result = await browser.storage.local.get(ENABLED_PLATFORMS_KEY)
  const stored = (result[ENABLED_PLATFORMS_KEY] as Partial<Record<ActivePlatformId, boolean>> | undefined) ?? {}
  const map = {} as Record<ActivePlatformId, boolean>
  for (const id of ACTIVE_PLATFORMS) {
    map[id] = stored[id] !== false
  }
  return map
}

export async function isPlatformEnabled(platform: PlatformId): Promise<boolean> {
  const result = await browser.storage.local.get(ENABLED_PLATFORMS_KEY)
  const stored = (result[ENABLED_PLATFORMS_KEY] as Partial<Record<PlatformId, boolean>> | undefined) ?? {}
  return stored[platform] !== false
}

export async function setPlatformEnabled(platform: ActivePlatformId, enabled: boolean): Promise<void> {
  const current = await getEnabledPlatforms()
  current[platform] = enabled
  await browser.storage.local.set({ [ENABLED_PLATFORMS_KEY]: current })
}

export async function isLegacyMigrated(): Promise<boolean> {
  const result = await browser.storage.local.get(LEGACY_MIGRATED_KEY)
  return result[LEGACY_MIGRATED_KEY] === true
}

export async function setLegacyMigrated(summary: LegacyMigrationSummary): Promise<void> {
  await browser.storage.local.set({
    [LEGACY_MIGRATED_KEY]: true,
    [LEGACY_MIGRATION_SUMMARY_KEY]: summary,
  })
}

export async function getLegacyMigrationSummary(): Promise<LegacyMigrationSummary | null> {
  const result = await browser.storage.local.get(LEGACY_MIGRATION_SUMMARY_KEY)
  return (result[LEGACY_MIGRATION_SUMMARY_KEY] as LegacyMigrationSummary) ?? null
}

export async function getCachedTwitterAccount(): Promise<CachedTwitterAccount | null> {
  const result = await browser.storage.local.get(TWITTER_ACCOUNT_KEY)
  return (result[TWITTER_ACCOUNT_KEY] as CachedTwitterAccount) ?? null
}

export async function setCachedTwitterAccount(account: Omit<CachedTwitterAccount, 'updatedAt'>): Promise<void> {
  const existing = await getCachedTwitterAccount()
  const merged: CachedTwitterAccount = {
    screenName: account.screenName ?? existing?.screenName,
    createdAt: account.createdAt ?? existing?.createdAt,
    followersCount: account.followersCount ?? existing?.followersCount,
    updatedAt: Date.now(),
  }
  await browser.storage.local.set({ [TWITTER_ACCOUNT_KEY]: merged })
}
