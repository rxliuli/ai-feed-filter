import type { PlatformId } from '@/lib/sites/types'

export type AiDisplayMode = 'collapsed' | 'hidden'

export type AiPresetCategory = 'noise' | 'topic'

export type AiSensitivity = 'strict' | 'balanced' | 'lenient'

export type AiProviderKind = 'shared-server' | 'byok'

export type AiClassifyPlatform = PlatformId | 'test' | 'unknown'

export interface AiTopicCriteria {
  true?: string
  false?: string
}

export interface AiWireTopic {
  id: string
  instructions: string
  criteria?: AiTopicCriteria
}

export interface AiTopicConfig {
  id: string
  name: string
  description: string
  /** Present for built-in presets; omitted for user custom topics */
  presetId?: string
  /** Built-in preset prompt revision; stale negativeExamples from older revisions are cleared on upgrade */
  promptRevision?: number
  /** Natural-language instructions (uses `{post}` placeholder for built-in presets) */
  prompt: string
  /** Optional true/false decision boundary criteria for TypeSafe noul evaluation */
  criteria?: AiTopicCriteria
  enabled: boolean
  /** Match threshold in [0, 1] */
  threshold: number
  /** Optional per-topic display override */
  displayModeOverride?: AiDisplayMode
  /** User-approved "Not <Topic>" examples (newest first, max 3) */
  negativeExamples: string[]
  /** Cumulative number of matched tweets */
  matched: number
}

export interface AiFilterSettings {
  /** Default display mode for AI-filtered tweets (default 'collapsed') */
  defaultDisplayMode: AiDisplayMode
  /** When true, call the configured System One endpoint directly with byokApiKey instead of shared server */
  useByok: boolean
  /** Stored only in extension-origin browser.storage.local; never sent to content script */
  byokApiKey: string
  /** Optional custom System One endpoint URL (full endpoint or base URL); empty falls back to TypeSafe AI default */
  byokEndpoint?: string
  /** Optional custom System One model ID; empty falls back to 'jev-latest' */
  byokModel?: string
  topics: AiTopicConfig[]
}

/** Sanitized config safe to pass to MAIN-world content script (excludes byokApiKey, byokEndpoint, byokModel) */
export interface AiContentConfig {
  defaultDisplayMode: AiDisplayMode
  /** True if user is either signed in (shared-server) or has a BYOK key configured */
  hasProvider: boolean
  providerKind: AiProviderKind
  /** Signature of enabled topics (prompts + negative examples) for cache invalidation */
  topicsSignature: string
  topics: Array<{
    id: string
    name: string
    enabled: boolean
    threshold: number
    displayModeOverride?: AiDisplayMode
  }>
}

export interface AiCreditUsageInfo {
  used: number
  limit: number
  remaining: number
  baseCostPerPost: number
  costPerTopic: number
}

export interface AiUsageInfo {
  used: number
  limit: number
  remaining: number
  resetAt: string
  credits?: AiCreditUsageInfo
}

export interface AiTweetInput {
  id: string
  text: string
}

export interface ClassifyAiBatchRequest {
  items: AiTweetInput[]
  platform: AiClassifyPlatform
}

export type ClassifyAiBatchInput = ClassifyAiBatchRequest | AiTweetInput[]

export interface AiClassificationBatchResult {
  results: Record<string, Record<string, number>>
  usage?: AiUsageInfo
  quotaExhausted?: boolean
  authRequired?: boolean
  error?: string
  errorCode?: string
  /** Suggested cooldown duration in ms before content scripts send another batch */
  retryAfterMs?: number
}

export interface AiMatchDecision {
  topicId: string
  topicName: string
  score: number
  displayMode: AiDisplayMode
}
