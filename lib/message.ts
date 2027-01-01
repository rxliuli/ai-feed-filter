import { defineExtensionMessaging } from '@webext-core/messaging'
import type { BlockLog, SignalCacheWriteItem } from './db'
import type { FilterAction, FilterRule, FilterStats } from './rules/types'
import type { ResolvedSignal, SignalCacheEntry } from './signals/types'
import type { RateLimitState } from './api/about-account'
import type { RemoteSignal } from './api/filter-server'
import type { LegacyIdbSnapshot } from './legacy-reader'
import type { LegacyMigrationSummary } from './settings'
import type { SubmitSignalInput, SubmitSignalsBatchInput } from './event-message'
import type { AiClassificationBatchResult, AiClassifyPlatform, AiContentConfig, ClassifyAiBatchInput } from './ai/types'
import type { ActivePlatformId, PlatformId } from './sites/types'
import type { AskAiSample } from './ask-ai/samples'
import type { UndoMutedWordInput } from './rules/muted-words-db'
import type { MuteWordToastPayload } from './ui/mute-word-toast'

export type ChangeType = 'rules' | 'stats' | 'settings' | 'ai'

export interface SaveRecentSamplesInput {
  platform: ActivePlatformId
  samples: AskAiSample[]
}

export interface RulePreviewInput {
  platform: ActivePlatformId
  name: string
  action: FilterAction
  condition?: string
  matchedIds?: string[]
}

export interface IncrementSiteStatsInput {
  platform: PlatformId
  delta: {
    scanned?: number
    marked?: number
    hidden?: number
    blocked?: number
  }
  ruleDeltas?: Record<string, number>
}

export interface InitData {
  rules: FilterRule[]
  stats: FilterStats
  enabled: boolean
  aiConfig: AiContentConfig
  legacyMigrated?: boolean
}

export interface ReportAiFeedbackInput {
  topicId: string
  /** Core post text (without context prefix) saved locally as a negativeExample */
  tweetText: string
  /** Exact text classified by AI (including Quote / subreddit / video context) for anonymized server telemetry */
  aiText?: string
  platform?: AiClassifyPlatform
  score?: number
  threshold?: number
  wasExpanded?: boolean
}

export interface ReportTwitterAccountInput {
  screenName?: string
  createdAt?: string
  followersCount?: number
}

export const messager = defineExtensionMessaging<{
  /** content/bridge → background: check if legacy x.com IDB was already migrated */
  isLegacyMigrated(): boolean
  /** content/bridge → background: import read-only snapshot of legacy x.com IDB */
  importLegacyData(snapshot: LegacyIdbSnapshot | null): LegacyMigrationSummary
  /** content/bridge → background: stream a chunk of non-expired legacy signal-cache entries */
  importLegacySignalCacheChunk(entries: SignalCacheEntry[]): number
  /** content/bridge → background: fetch initial rules, stats, and enabled flag */
  getInitData(platform?: PlatformId): InitData
  /** content/bridge → background: fetch latest merged rules */
  getMergedRules(platform?: PlatformId): FilterRule[]
  /** content/bridge → background: fetch global/platform filter enabled flag */
  getFilterEnabled(platform?: PlatformId): boolean
  /** content → background: atomically increment platform + global stats */
  incrementSiteStats(input: IncrementSiteStatsInput): void
  /** content/bridge → background: persist a block log entry */
  addBlockLog(log: BlockLog): void
  /** content/bridge → background: community signal local cache & rate limit */
  getSignalCacheEntry(accountId: string): SignalCacheEntry | undefined
  getSignalCacheEntries(accountIds: string[]): Record<string, SignalCacheEntry>
  setConfirmedSignal(input: { accountId: string; signal: ResolvedSignal }): void
  setUnconfirmedSignal(accountId: string): void
  setSignalCacheBatch(entries: SignalCacheWriteItem[]): void
  getTwitterRateLimitState(): RateLimitState | undefined
  setTwitterRateLimitState(state: RateLimitState): void
  getObserverId(): string
  /** content/bridge → background: community signal server API */
  getSignal(accountId: string): RemoteSignal | null
  getSignalsBatch(accountIds: string[]): Record<string, RemoteSignal | null>
  submitSignal(input: SubmitSignalInput): void
  submitSignalsBatch(input: SubmitSignalsBatchInput): void
  /** content/bridge → background: sync subscribed/published rules */
  syncRules(force?: boolean): boolean
  /** content/bridge → background: open options page with subscribe preview */
  openSubscribe(remoteId: string): void
  /** content/bridge → background: report logged-in x.com account info for publish checks */
  reportTwitterAccount(input: ReportTwitterAccountInput): void
  /** options/popup → background: broadcast change to x.com tabs */
  notifyDataChanged(type: ChangeType): void
  /** background → content/bridge: notify x.com tab that rules/settings changed */
  dataChanged(type: ChangeType): void
  /** content/bridge → background: AI filtering config, classification, and feedback */
  getAiConfig(): AiContentConfig
  classifyTweetsAi(input: ClassifyAiBatchInput): AiClassificationBatchResult
  reportAiFeedback(input: ReportAiFeedbackInput): void
  saveAiMatchStats(topicCounts: Record<string, number>): void
  /** background → options: open subscribe preview in an already-open options tab */
  openSubscribeInOptions(remoteId: string): void
  /** content/bridge → background: cache recent page samples for Ask AI testing */
  saveRecentSamples(input: SaveRecentSamplesInput): void
  /** sidepanel/options → background: detect platform of currently active tab */
  getActiveTabPlatform(): ActivePlatformId | null
  /** sidepanel/options → background: detect platform and URL of currently active tab */
  getActiveTabInfo(): { platform: ActivePlatformId | null; url?: string }
  /** sidepanel/options → background → active tab: fetch all live parsed samples from the current page */
  getLivePageSamples(platform: ActivePlatformId): AskAiSample[]
  /** sidepanel/options → background → active tab: highlight items matching a draft rule on the live page */
  setRulePreview(input: RulePreviewInput | null): { matchedCount: number; total: number }
  /** content/bridge → background: fetch active rule preview state so pagination/reload preserves preview */
  getActiveRulePreview(): RulePreviewInput | null
  /** background → content (ISOLATED): show toast after muting a selected word via context menu */
  showMuteWordToast(payload: MuteWordToastPayload): void
  /** content (ISOLATED) → background: undo a muted/unmuted word action from context menu */
  undoMuteWord(input: UndoMutedWordInput): { undone: boolean }
  /** content (ISOLATED) → background: sync context menu title (Mute/Unmute) for current selection */
  syncMuteWordMenu(input: { text: string }): void
}>()
