import type { PlatformId } from '@/lib/sites/types'

/** Action to take when a rule matches */
export type FilterAction = 'mark' | 'hide' | 'block'

/** A single filter rule (merged view used at runtime) */
export interface FilterRule {
  id: string
  /** Target platform where this rule applies (single platform per rule) */
  platform: PlatformId
  name: string
  description?: string
  enabled: boolean
  /** Expression string evaluated by the rule engine, e.g. "user.followers / user.following < 0.01" */
  condition?: string
  /** Effective action: actionOverride ?? defaultAction */
  action: FilterAction
  /** The rule-defined action (from CustomRule / remote creator) */
  defaultAction: FilterAction
  /** User's local override — takes precedence over defaultAction */
  actionOverride?: FilterAction
  /** Lowercase screen names (no @ prefix) to match against — loaded on-demand (omitted in list views) */
  screenNames?: string[]
  /** Compact Base64 64-bit hash index for large screenNames lists (>2k handles) sent to content scripts */
  screenNameIndex?: string
  /** Total number of screen names stored for this rule (always present in metadata) */
  screenNameCount?: number
  /** Match statistics */
  stats: { matched: number }
  /** Source tracking for synced rules */
  source?: RuleSource
}

/** Source tracking for synced rules */
export interface RuleSource {
  type: 'local' | 'subscribed' | 'published'
  remoteId?: string
  updatedAt?: string
  authorScreenName?: string
  authorName?: string
}

/** A user-created custom rule definition (stored in IDB `rules` store) */
export interface CustomRule {
  id: string
  /** Target platform where this rule applies (single platform per rule) */
  platform: PlatformId
  name: string
  description?: string
  condition?: string
  action: FilterAction
  /** Transient in-memory field used when creating/editing; persisted separately in `rule-screen-names` store */
  screenNames?: string[]
  /** Total number of screen names stored in `rule-screen-names` */
  screenNameCount?: number
  source?: RuleSource
}

/** Per-rule user configuration, stored in kv['rule-configs'] */
export interface RuleConfig {
  enabled: boolean
  /** User's local action override. When set, takes precedence over CustomRule.action. */
  actionOverride?: FilterAction
}

/** Aggregated statistics */
export interface FilterStats {
  totalScanned: number
  totalMarked: number
  totalHidden: number
  totalBlocked: number
}
