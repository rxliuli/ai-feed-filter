import { getToken } from '@/lib/auth/token'
import { getAiProviderCacheScope } from './byok'
import {
  computeTopicsSignature,
  MAX_FREE_CUSTOM_AI_TOPICS,
  MAX_NEGATIVE_EXAMPLES,
  mergeWithBuiltinPresets,
  sha256Hex,
} from './presets'
import type { AiContentConfig, AiFilterSettings, AiTopicConfig, AiUsageInfo } from './types'

const AI_SETTINGS_KEY = 'ai-filter-settings'
const AI_USAGE_CACHE_KEY = 'ai-usage-cache'

export interface CachedAiUsage extends AiUsageInfo {
  updatedAt: number
}

export async function getAiSettings(): Promise<AiFilterSettings> {
  const result = await browser.storage.local.get(AI_SETTINGS_KEY)
  const raw = result[AI_SETTINGS_KEY] as Partial<AiFilterSettings> | undefined
  return mergeWithBuiltinPresets(raw)
}

export async function saveAiSettings(settings: AiFilterSettings): Promise<void> {
  await browser.storage.local.set({ [AI_SETTINGS_KEY]: settings })
}

export function hasActiveByok(settings: Pick<AiFilterSettings, 'useByok' | 'byokApiKey'>): boolean {
  return settings.useByok && settings.byokApiKey.trim().length > 0
}

/**
 * Enforce the Free-tier limit on enabled custom topics (topics without `presetId`).
 * Keeps the first `maxCustom` enabled custom topics and disables any extras without deleting them.
 */
export function clampEnabledCustomTopics(
  topics: AiTopicConfig[],
  maxCustom: number = MAX_FREE_CUSTOM_AI_TOPICS,
): { topics: AiTopicConfig[]; trimmed: boolean } {
  let enabledCustomSeen = 0
  let trimmed = false
  const next = topics.map((t) => {
    if (!t.presetId && t.enabled) {
      enabledCustomSeen++
      if (enabledCustomSeen > maxCustom) {
        trimmed = true
        return { ...t, enabled: false }
      }
    }
    return t
  })
  return { topics: trimmed ? next : topics, trimmed }
}

/**
 * Pure state transition when BYOK settings change.
 * Enforces two invariants:
 * 1. (!isSignedIn && !hasActiveByok) => all topics must be disabled.
 * 2. (isSignedIn && !hasActiveByok) => at most MAX_FREE_CUSTOM_AI_TOPICS custom topics stay enabled.
 */
export function applyByokSettingsChange(
  settings: AiFilterSettings,
  patch: Partial<Pick<AiFilterSettings, 'useByok' | 'byokApiKey' | 'byokEndpoint' | 'byokModel'>>,
  isSignedIn: boolean,
): { next: AiFilterSettings; disabledTopics: boolean; trimmedCustomTopics: boolean } {
  const candidate: AiFilterSettings = {
    ...settings,
    ...patch,
  }
  if ('byokEndpoint' in patch) {
    const trimmed = patch.byokEndpoint?.trim() ?? ''
    if (trimmed) {
      candidate.byokEndpoint = trimmed
    } else {
      delete candidate.byokEndpoint
    }
  }
  if ('byokModel' in patch) {
    const trimmed = patch.byokModel?.trim() ?? ''
    if (trimmed) {
      candidate.byokModel = trimmed
    } else {
      delete candidate.byokModel
    }
  }
  if (!hasActiveByok(candidate)) {
    if (!isSignedIn) {
      const hadEnabled = candidate.topics.some((t) => t.enabled)
      if (hadEnabled) {
        return {
          next: {
            ...candidate,
            topics: candidate.topics.map((t) => (t.enabled ? { ...t, enabled: false } : t)),
          },
          disabledTopics: true,
          trimmedCustomTopics: false,
        }
      }
      return { next: candidate, disabledTopics: false, trimmedCustomTopics: false }
    }

    const { topics, trimmed } = clampEnabledCustomTopics(candidate.topics)
    if (trimmed) {
      return {
        next: { ...candidate, topics },
        disabledTopics: false,
        trimmedCustomTopics: true,
      }
    }
  }
  return { next: candidate, disabledTopics: false, trimmedCustomTopics: false }
}

/**
 * Disable all enabled AI topics when the user is signed out and does not have BYOK active.
 * Returns true if any topic was actually disabled.
 */
export async function disableAllAiTopicsIfNoByok(): Promise<boolean> {
  const settings = await getAiSettings()
  if (hasActiveByok(settings)) return false
  if (!settings.topics.some((t) => t.enabled)) return false
  await saveAiSettings({
    ...settings,
    topics: settings.topics.map((t) => (t.enabled ? { ...t, enabled: false } : t)),
  })
  return true
}

export async function getAiContentConfig(): Promise<AiContentConfig> {
  const [settings, token] = await Promise.all([getAiSettings(), getToken()])
  const byokReady = hasActiveByok(settings)
  const hasProvider = byokReady || Boolean(token)
  const effectiveTopics = hasProvider && !byokReady ? clampEnabledCustomTopics(settings.topics).topics : settings.topics
  const baseTopicsSignature = computeTopicsSignature(effectiveTopics)
  const providerScope = getAiProviderCacheScope(settings)
  const topicsSignature = providerScope
    ? `${baseTopicsSignature}#${(await sha256Hex(providerScope)).slice(0, 16)}`
    : baseTopicsSignature
  return {
    defaultDisplayMode: settings.defaultDisplayMode,
    hasProvider,
    providerKind: byokReady ? 'byok' : 'shared-server',
    topicsSignature,
    topics: effectiveTopics.map((t) => ({
      id: t.id,
      name: t.name,
      enabled: hasProvider ? t.enabled : false,
      threshold: t.threshold,
      displayModeOverride: t.displayModeOverride,
    })),
  }
}

export async function addTopicNegativeExample(topicId: string, tweetText: string): Promise<AiFilterSettings> {
  const settings = await getAiSettings()
  const cleaned = tweetText.trim().replace(/\s+/g, ' ').slice(0, 200)
  if (!cleaned) return settings

  const nextTopics = settings.topics.map((topic) => {
    if (topic.id !== topicId) return topic
    const deduped = [cleaned, ...topic.negativeExamples.filter((ex) => ex !== cleaned)].slice(0, MAX_NEGATIVE_EXAMPLES)
    return { ...topic, negativeExamples: deduped }
  })

  const updated: AiFilterSettings = { ...settings, topics: nextTopics }
  await saveAiSettings(updated)
  return updated
}

export async function incrementAiTopicMatches(topicCounts: Record<string, number>): Promise<void> {
  const entries = Object.entries(topicCounts).filter(([, count]) => count > 0)
  if (entries.length === 0) return

  const settings = await getAiSettings()
  const countMap = new Map(entries)
  const nextTopics = settings.topics.map((topic) => {
    const delta = countMap.get(topic.id)
    return delta ? { ...topic, matched: (topic.matched ?? 0) + delta } : topic
  })
  await saveAiSettings({ ...settings, topics: nextTopics })
}

export async function getCachedAiUsage(): Promise<CachedAiUsage | null> {
  const result = await browser.storage.local.get(AI_USAGE_CACHE_KEY)
  const cached = result[AI_USAGE_CACHE_KEY] as CachedAiUsage | undefined
  if (!cached) return null
  // Discard stale usage from a previous UTC day
  if (cached.resetAt && Date.now() >= new Date(cached.resetAt).getTime()) {
    return null
  }
  return cached
}

export async function setCachedAiUsage(usage: AiUsageInfo): Promise<void> {
  const entry: CachedAiUsage = { ...usage, updatedAt: Date.now() }
  await browser.storage.local.set({ [AI_USAGE_CACHE_KEY]: entry })
}

export async function clearCachedAiUsage(): Promise<void> {
  await browser.storage.local.remove(AI_USAGE_CACHE_KEY)
}
