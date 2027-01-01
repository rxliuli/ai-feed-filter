import { ulid } from 'ulid'
import {
  addSubscribedRule,
  convertToLocal,
  demotePublishedToSubscribed,
  findRuleByRemoteId,
  getKvValue,
  getMergedRules,
  markAsPublished,
  setKvValue,
  updateRuleFromRemote,
} from './db'
import {
  ApiError,
  getMyRules,
  getRuleDetail,
  getRuleScreenNames,
  NotModifiedError,
  type RemoteRule,
} from './api/filter-server'
import type { CustomRule, FilterAction, FilterRule, RuleConfig } from './rules/types'
import { resolveRemotePlatform } from './rules/remote-filter'

const SYNC_KEY = 'lastSyncAt'
const SYNC_INTERVAL = 30 * 60_000 // 30 minutes

export async function syncRules(force?: boolean): Promise<boolean> {
  // Rate limit: once per 30 minutes (skip when forced, e.g. user opened the UI)
  if (!force) {
    const lastSync = await getKvValue(SYNC_KEY)
    if (lastSync && Date.now() - lastSync < SYNC_INTERVAL) {
      return false
    }
  }

  const rules = await getMergedRules()
  const syncable = rules.filter(
    (r): r is FilterRule & { source: NonNullable<FilterRule['source']> } =>
      !!r.source?.remoteId && (r.source.type === 'subscribed' || r.source.type === 'published'),
  )

  if (syncable.length === 0) {
    await setKvValue(SYNC_KEY, Date.now())
    return false
  }

  let updated = false
  const SYNC_CONCURRENCY = 4
  let cursor = 0

  const worker = async () => {
    while (cursor < syncable.length) {
      const rule = syncable[cursor++]!
      try {
        const detail = await getRuleDetail(rule.source.remoteId!, rule.source.updatedAt)
        // Got 200 — fetch versioned immutable screen names separately (skip when rule has no screen names)
        const screenNames =
          detail.screenNameCount > 0 ? await getRuleScreenNames(rule.source.remoteId!, detail.updatedAt) : []
        await updateRuleFromRemote(rule.source.remoteId!, {
          platform: detail.platform ? resolveRemotePlatform(detail.platform) : undefined,
          name: detail.name,
          description: detail.description ?? undefined,
          action: detail.action,
          condition: detail.condition ?? undefined,
          screenNames,
          updatedAt: detail.updatedAt,
          authorScreenName: detail.authorScreenName,
          authorName: detail.authorName,
        })
        updated = true
      } catch (err) {
        if (err instanceof NotModifiedError) {
          // 304 — no changes
          continue
        }
        // 404 — convert to local
        if (err instanceof ApiError && err.status === 404) {
          await convertToLocal(rule.source.remoteId!)
          updated = true
        }
        // Other errors — skip silently
      }
    }
  }

  const workerCount = Math.min(SYNC_CONCURRENCY, syncable.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  await setKvValue(SYNC_KEY, Date.now())
  return updated
}

/** Fetch the latest version of a single remote rule and update local IDB. */
export async function syncSingleRule(remoteId: string): Promise<boolean> {
  try {
    const detail = await getRuleDetail(remoteId)
    const screenNames = detail.screenNameCount > 0 ? await getRuleScreenNames(remoteId, detail.updatedAt) : []
    await updateRuleFromRemote(remoteId, {
      platform: detail.platform ? resolveRemotePlatform(detail.platform) : undefined,
      name: detail.name,
      description: detail.description ?? undefined,
      action: detail.action,
      condition: detail.condition ?? undefined,
      screenNames,
      updatedAt: detail.updatedAt,
      authorScreenName: detail.authorScreenName,
      authorName: detail.authorName,
    })
    return true
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      await convertToLocal(remoteId)
      return true
    }
    return false
  }
}

export interface ImportPublishedDeps {
  getMyRules: () => Promise<RemoteRule[]>
  getRuleDetail: (id: string) => Promise<RemoteRule>
  getRuleScreenNames: (id: string) => Promise<string[]>
}

const defaultImportDeps: ImportPublishedDeps = {
  getMyRules,
  getRuleDetail,
  getRuleScreenNames,
}

/**
 * Sync the logged-in user's published rules into local extension IDB.
 * Also demotes any stale local `published` rules that do not belong to the
 * newly signed-in account back to `subscribed`.
 */
export async function importPublishedRulesOnLogin(
  deps: ImportPublishedDeps = defaultImportDeps,
): Promise<{ imported: number; promoted: number; demoted: number }> {
  const myRules = await deps.getMyRules()
  const myRemoteIds = new Set(myRules.map((r) => r.id))
  const demoted = await demotePublishedToSubscribed(myRemoteIds)
  let imported = 0
  let promoted = 0
  for (const remote of myRules) {
    const existing = await findRuleByRemoteId(remote.id)
    if (existing) {
      if (existing.source?.type === 'subscribed') {
        await markAsPublished(existing.id, remote.id, remote.updatedAt, remote.authorScreenName, remote.authorName)
        promoted++
      }
      continue
    }
    const detail = await deps.getRuleDetail(remote.id)
    const screenNames = detail.screenNameCount > 0 ? await deps.getRuleScreenNames(remote.id) : []
    const rule: CustomRule = {
      id: ulid(),
      platform: resolveRemotePlatform(detail.platform),
      name: detail.name,
      description: detail.description ?? undefined,
      condition: detail.condition ?? undefined,
      action: (detail.action as FilterAction) || 'mark',
      screenNames: screenNames.length > 0 ? screenNames : undefined,
      source: {
        type: 'published',
        remoteId: remote.id,
        updatedAt: detail.updatedAt,
        ...(detail.authorScreenName ? { authorScreenName: detail.authorScreenName } : {}),
        ...(detail.authorName ? { authorName: detail.authorName } : {}),
      },
    }
    const config: RuleConfig = { enabled: true }
    await addSubscribedRule(rule, config)
    imported++
  }
  return { imported, promoted, demoted }
}

/**
 * Demotes all local `published` rules to `subscribed` when the user signs out
 * or their session expires (401), so rules stay active locally and can be
 * viewed, overridden, or unsubscribed without getting locked.
 */
export async function demotePublishedRulesOnLogout(): Promise<number> {
  return demotePublishedToSubscribed()
}
