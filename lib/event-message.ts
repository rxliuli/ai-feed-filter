import { defineCustomEventMessaging } from '@webext-core/messaging/page'
import type { RemoteSignal, SubmitSignalObservation } from './api/filter-server'
import type { BlockLog, SignalCacheWriteItem } from './db'
import type { FilterRule } from './rules/types'
import type { ResolvedSignal, SignalCacheEntry } from './signals/types'
import type { RateLimitState } from './api/about-account'
import type { LegacyIdbSnapshot } from './legacy-reader'
import type { LegacyMigrationSummary } from './settings'
import type {
  ChangeType,
  IncrementSiteStatsInput,
  InitData,
  ReportAiFeedbackInput,
  ReportTwitterAccountInput,
  RulePreviewInput,
  SaveRecentSamplesInput,
} from './message'
import type { AskAiSample } from './ask-ai/samples'
import type { AiClassificationBatchResult, AiContentConfig, ClassifyAiBatchInput } from './ai/types'
import type { PlatformId } from './sites/types'

// Nullable, not just optional — see resolve.ts's submitObservation: once an account's
// signal resolves at all, every field is submitted as an explicit value-or-null so the
// server can build quorum around "confirmed: this account genuinely has no X" (e.g.
// political/major-org accounts with no based_in), not just "confirmed value Y".
export interface SubmitSignalInput {
  accountId: string
  observerId: string
  basedIn?: string | null
  granularity?: 'country' | 'region' | null
  connectedRegion?: string | null
  connectedPlatform?: string | null
  likelyProxy?: boolean | null
}

export interface SubmitSignalsBatchInput {
  observerId: string
  observations: SubmitSignalObservation[]
}

export const BRIDGE_PING_EVENT = 'twitter-filter:bridge-ping'
export const BRIDGE_READY_EVENT = 'twitter-filter:bridge-ready'

/**
 * Wait for ISOLATED-world `bridge.content.ts` to announce readiness.
 * Checks `settled` immediately after the synchronous initial ping so no
 * 50ms `setInterval` is leaked when the bridge registered its listener first.
 */
export function waitForBridge(timeoutMs = 5000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    let pingTimer: ReturnType<typeof setInterval> | null = null
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null

    const done = () => {
      if (settled) return
      settled = true
      window.removeEventListener(BRIDGE_READY_EVENT, done)
      if (pingTimer !== null) {
        clearInterval(pingTimer)
        pingTimer = null
      }
      if (timeoutTimer !== null) {
        clearTimeout(timeoutTimer)
        timeoutTimer = null
      }
      resolve()
    }

    window.addEventListener(BRIDGE_READY_EVENT, done, { once: true })
    // Ping immediately in case bridge.content.ts already initialized before us
    window.dispatchEvent(new CustomEvent(BRIDGE_PING_EVENT))
    if (settled) return
    pingTimer = setInterval(() => {
      window.dispatchEvent(new CustomEvent(BRIDGE_PING_EVENT))
    }, 50)
    timeoutTimer = setTimeout(done, timeoutMs)
  })
}

export const eventMessager = defineCustomEventMessaging<{
  /** MAIN world → ISOLATED world bridge: legacy x.com IDB migration */
  isLegacyMigrated(): boolean
  importLegacyData(snapshot: LegacyIdbSnapshot | null): LegacyMigrationSummary
  importLegacySignalCacheChunk(entries: SignalCacheEntry[]): number
  /** MAIN world → ISOLATED world bridge: extension-origin DB & settings */
  getInitData(platform?: PlatformId): InitData
  getMergedRules(platform?: PlatformId): FilterRule[]
  getFilterEnabled(platform?: PlatformId): boolean
  incrementSiteStats(input: IncrementSiteStatsInput): void
  addBlockLog(log: BlockLog): void
  getSignalCacheEntry(accountId: string): SignalCacheEntry | undefined
  getSignalCacheEntries(accountIds: string[]): Record<string, SignalCacheEntry>
  setConfirmedSignal(input: { accountId: string; signal: ResolvedSignal }): void
  setUnconfirmedSignal(accountId: string): void
  setSignalCacheBatch(entries: SignalCacheWriteItem[]): void
  getTwitterRateLimitState(): RateLimitState | undefined
  setTwitterRateLimitState(state: RateLimitState): void
  getObserverId(): string
  /** MAIN world → ISOLATED world bridge: trigger rule sync */
  syncRules(force?: boolean): boolean
  /** MAIN world → ISOLATED world bridge: open options UI and subscribe to a remote rule */
  openSubscribe(remoteId: string): void
  /** MAIN world → ISOLATED world bridge: community signal server API */
  getSignal(accountId: string): RemoteSignal | null
  getSignalsBatch(accountIds: string[]): Record<string, RemoteSignal | null>
  submitSignal(input: SubmitSignalInput): void
  submitSignalsBatch(input: SubmitSignalsBatchInput): void
  /** MAIN world → ISOLATED world bridge: report logged-in x.com account info */
  reportTwitterAccount(input: ReportTwitterAccountInput): void
  /** MAIN world → ISOLATED world bridge: AI filtering config, classification, and feedback */
  getAiConfig(): AiContentConfig
  classifyTweetsAi(input: ClassifyAiBatchInput): AiClassificationBatchResult
  reportAiFeedback(input: ReportAiFeedbackInput): void
  saveAiMatchStats(topicCounts: Record<string, number>): void
  /** MAIN world → ISOLATED world bridge: cache recent page samples for Ask AI */
  saveRecentSamples(input: SaveRecentSamplesInput): void
  getActiveRulePreview(): RulePreviewInput | null
  /** ISOLATED world bridge → MAIN world: fetch live samples or toggle draft rule preview */
  getLivePageSamples(): AskAiSample[]
  setRulePreview(input: RulePreviewInput | null): { matchedCount: number; total: number }
  /** ISOLATED world bridge → MAIN world: rules or settings changed in extension UI */
  dataChanged(type: ChangeType): void
}>({ namespace: 'twitter-filter' })
