import { describe, it, expect } from 'vitest'
import { conditionUsesSignalFields, rulesUseSignalFields } from './detect'
import type { FilterRule } from '../rules/types'

describe('conditionUsesSignalFields', () => {
  it('detects each of the five signal fields', () => {
    expect(conditionUsesSignalFields('user.based_in == "Thailand"')).toBe(true)
    expect(conditionUsesSignalFields('user.based_in_granularity == "country"')).toBe(true)
    expect(conditionUsesSignalFields('user.likely_proxy == true')).toBe(true)
    expect(conditionUsesSignalFields('user.connected_region == "Japan"')).toBe(true)
    expect(conditionUsesSignalFields('user.connected_platform contains "Android"')).toBe(true)
  })

  it('detects the field when combined with other conditions', () => {
    expect(conditionUsesSignalFields('user.followers < 5 && user.based_in == "XX"')).toBe(true)
  })

  it('returns false for conditions that do not reference a signal field', () => {
    expect(conditionUsesSignalFields('user.followers < 5')).toBe(false)
    expect(conditionUsesSignalFields('user.location contains "Thailand"')).toBe(false)
  })

  it('returns false for missing/empty conditions', () => {
    expect(conditionUsesSignalFields(undefined)).toBe(false)
    expect(conditionUsesSignalFields(null)).toBe(false)
    expect(conditionUsesSignalFields('')).toBe(false)
  })
})

describe('rulesUseSignalFields', () => {
  function makeRule(overrides: Partial<FilterRule> = {}): FilterRule {
    return {
      id: 'r1',
      platform: 'x',
      name: 'Test',
      enabled: true,
      action: 'hide',
      defaultAction: 'hide',
      stats: { matched: 0 },
      ...overrides,
    }
  }

  it('is true when an enabled rule uses a signal field', () => {
    expect(rulesUseSignalFields([makeRule({ condition: 'user.based_in == "XX"' })])).toBe(true)
  })

  it('is false when the only matching rule is disabled', () => {
    expect(rulesUseSignalFields([makeRule({ condition: 'user.based_in == "XX"', enabled: false })])).toBe(false)
  })

  it('is false when no rule uses a signal field', () => {
    expect(rulesUseSignalFields([makeRule({ condition: 'user.followers < 5' })])).toBe(false)
  })

  it('is false for an empty rule set', () => {
    expect(rulesUseSignalFields([])).toBe(false)
  })
})
