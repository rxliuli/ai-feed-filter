import type { FilterRule } from '../rules/types'

/** Matches any rule condition that references a community signal cache field.
 * Keep in sync with the same pattern duplicated server-side in filter-server's
 * src/services/rules.ts — they can't share code across packages, but must agree
 * on which fields count. */
export const SIGNAL_FIELD_PATTERN =
  /user\.(based_in|based_in_granularity|likely_proxy|connected_region|connected_platform)\b/

export function conditionUsesSignalFields(condition?: string | null): boolean {
  return !!condition && SIGNAL_FIELD_PATTERN.test(condition)
}

export function rulesUseSignalFields(rules: FilterRule[]): boolean {
  return rules.some((r) => r.enabled && conditionUsesSignalFields(r.condition))
}
