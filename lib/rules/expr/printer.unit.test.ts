import { describe, it, expect } from 'vitest'
import { formatExpr } from './index'

describe('formatExpr', () => {
  describe('basic spacing', () => {
    it('adds spaces around binary operators', () => {
      expect(formatExpr('tweet.lang=="und"&&tweet.is_reply==true')).toBe(
        'tweet.lang == "und" && tweet.is_reply == true',
      )
    })

    it('adds spaces around || as well', () => {
      expect(formatExpr('a==1||b==2')).toBe('a == 1\n|| b == 2')
    })

    it('no space after unary operators', () => {
      expect(formatExpr('!tweet.is_reply')).toBe('!tweet.is_reply')
      expect(formatExpr('- 5')).toBe('-5')
    })

    it('keeps variable paths tight', () => {
      expect(formatExpr('tweet . user . name')).toBe('tweet.user.name')
    })

    it('formats function calls with comma spacing', () => {
      expect(formatExpr('in_list("a","b","c")')).toBe('in_list("a", "b", "c")')
    })
  })

  describe('top-level || layout', () => {
    it('splits top-level || onto separate lines', () => {
      expect(formatExpr('a||b||c')).toBe('a\n|| b\n|| c')
    })

    it('keeps && inline within a branch', () => {
      expect(formatExpr('a && b || c && d')).toBe('a && b\n|| c && d')
    })

    it('does not split || inside parens', () => {
      expect(formatExpr('a && (b || c)')).toBe('a && (b || c)')
    })
  })

  describe('precedence and parens', () => {
    it('drops redundant parens around same-precedence left child', () => {
      expect(formatExpr('(a && b) && c')).toBe('a && b && c')
    })

    it('keeps parens around equal-precedence right child (left-assoc)', () => {
      expect(formatExpr('a - (b - c)')).toBe('a - (b - c)')
    })

    it('drops parens around higher-precedence child', () => {
      expect(formatExpr('(a == 1) && (b == 2)')).toBe('a == 1 && b == 2')
    })

    it('adds parens around lower-precedence child', () => {
      // `&&` binds tighter than `||`, so `(a || b) && c` needs parens
      expect(formatExpr('(a || b) && c')).toBe('(a || b) && c')
    })

    it('parenthesizes binary operand under unary !', () => {
      expect(formatExpr('!(a && b)')).toBe('!(a && b)')
    })

    it('handles !! without parens', () => {
      expect(formatExpr('!!a')).toBe('!!a')
    })

    it('handles complex || with nested && groups', () => {
      expect(formatExpr('(a && b) || (c && d)')).toBe('a && b\n|| c && d')
    })

    it('preserves parens when mixing || and && correctly', () => {
      expect(formatExpr('a || (b && c)')).toBe('a\n|| b && c')
    })
  })

  describe('literals', () => {
    it('escapes double quotes and backslashes in strings', () => {
      // Use a single-quoted source string containing a literal " character.
      expect(formatExpr(`tweet.text == 'hi "there"'`)).toBe(`tweet.text == "hi \\"there\\""`)
    })

    it('round-trips regex backslashes without doubling', () => {
      // \d should stay as \d (no unnecessary escaping)
      const input = String.raw`user.screen_name matches "\d{4,5}"`
      const formatted = formatExpr(input)
      expect(formatted).toBe(input)
      // formatting again should be stable (idempotent)
      expect(formatExpr(formatted)).toBe(formatted)
    })

    it('normalizes escaped backslash before regex metachar', () => {
      // \\d in source → value \d → output \d (canonical form)
      const input = String.raw`x matches "\\d"`
      expect(formatExpr(input)).toBe(String.raw`x matches "\d"`)
    })

    it('escapes backslash at end of string', () => {
      // trailing \ must be escaped so it doesn't merge with closing quote
      expect(formatExpr(`x == 'hello\\\\'`)).toBe(String.raw`x == "hello\\"`)
    })

    it('formats booleans and null', () => {
      expect(formatExpr('x==true||y==false||z==null')).toBe('x == true\n|| y == false\n|| z == null')
    })
  })

  describe('robustness', () => {
    it('returns empty string for empty input', () => {
      expect(formatExpr('')).toBe('')
      expect(formatExpr('   ')).toBe('')
    })

    it('returns input unchanged on parse error', () => {
      expect(formatExpr('a && ')).toBe('a &&')
    })
  })
})
