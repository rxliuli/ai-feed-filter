import { describe, it, expect } from 'vitest'
import { parseSource, inferGranularity } from './about-account'

describe('parseSource', () => {
  it('splits the iOS/desktop suffix into platform', () => {
    expect(parseSource('Thailand App Store')).toEqual({ region: 'Thailand', platform: 'App Store' })
  })

  it('splits the Android suffix (real-world sample, 2026-07-22)', () => {
    expect(parseSource('Uzbekistan Android App')).toEqual({ region: 'Uzbekistan', platform: 'Android App' })
  })

  it('splits Play Store / Google Play variants', () => {
    expect(parseSource('Japan Play Store')).toEqual({ region: 'Japan', platform: 'Play Store' })
    expect(parseSource('Japan Google Play')).toEqual({ region: 'Japan', platform: 'Google Play' })
  })

  it('keeps an unrecognized suffix as part of region rather than guessing a platform', () => {
    expect(parseSource('Japan Web Browser')).toEqual({ region: 'Japan Web Browser', platform: null })
  })

  it('handles a region with no suffix at all', () => {
    expect(parseSource('North America')).toEqual({ region: 'North America', platform: null })
  })

  it('recognizes a bare platform token with no region at all (real-world sample, 2026-07-22 — CNN, X, instagram, YouTube, etc. all report "Web")', () => {
    expect(parseSource('Web')).toEqual({ region: null, platform: 'Web' })
  })
})

describe('inferGranularity', () => {
  it('classifies known continent-level buckets as region', () => {
    expect(inferGranularity('North America')).toBe('region')
    expect(inferGranularity('Oceania')).toBe('region')
  })

  it('classifies anything else as country', () => {
    expect(inferGranularity('Thailand')).toBe('country')
    expect(inferGranularity('Uzbekistan')).toBe('country')
  })
})
