import { describe, expect, it } from 'vitest'
import { maskEmail } from './mask-email'

describe('maskEmail', () => {
  it('masks normal emails with local part length >= 3', () => {
    expect(maskEmail('rxliuli@gmail.com')).toBe('rx***@gmail.com')
    expect(maskEmail('abc@example.com')).toBe('ab***@example.com')
    expect(maskEmail('first.last+tag@sub.domain.org')).toBe('fi***@sub.domain.org')
  })

  it('masks short local parts (length 1 or 2) keeping only the first character', () => {
    expect(maskEmail('a@gmail.com')).toBe('a***@gmail.com')
    expect(maskEmail('ab@gmail.com')).toBe('a***@gmail.com')
  })

  it('trims surrounding whitespace', () => {
    expect(maskEmail('  rxliuli@gmail.com  ')).toBe('rx***@gmail.com')
    expect(maskEmail('\ta@gmail.com\n')).toBe('a***@gmail.com')
  })

  it('handles empty and whitespace-only strings safely', () => {
    expect(maskEmail('')).toBe('')
    expect(maskEmail('   ')).toBe('')
  })

  it('handles malformed strings without @ or missing parts safely', () => {
    expect(maskEmail('not-an-email')).toBe('no***')
    expect(maskEmail('ab')).toBe('a***')
    expect(maskEmail('a')).toBe('a***')
    expect(maskEmail('@gmail.com')).toBe('***@gmail.com')
    expect(maskEmail('abc@')).toBe('ab***@')
  })
})
