import type { RemoteRule } from '@/lib/api/filter-server'
import { isPlatformId, type ActivePlatformId, type PlatformId } from '@/lib/sites/types'

export function resolveRemotePlatform(platform?: string | null): PlatformId {
  return isPlatformId(platform) ? platform : 'x'
}

export function filterRemoteRulesByPlatform(
  rules: RemoteRule[],
  platformFilter: 'all' | ActivePlatformId,
): RemoteRule[] {
  if (platformFilter === 'all') return rules
  return rules.filter((r) => resolveRemotePlatform(r.platform) === platformFilter)
}

export function filterRecommendedRules(
  rules: RemoteRule[],
  localByRemoteId: ReadonlyMap<string, unknown> | ReadonlySet<string>,
  platformFilter: 'all' | ActivePlatformId,
): RemoteRule[] {
  return filterRemoteRulesByPlatform(rules, platformFilter).filter((r) => !localByRemoteId.has(r.id))
}
