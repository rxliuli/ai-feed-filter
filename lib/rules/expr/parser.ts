import { type Token, TokenType, tokenize } from './lexer'
import type { Expr } from './types'

/**
 * Recursive descent parser for filter expressions.
 *
 * Precedence (lowest to highest):
 *   ||  →  &&  →  ==,!=  →  <,>,<=,>=  →  contains,matches  →  +,-  →  *,/  →  !,unary-  →  call/primary
 */
export function parse(input: string): Expr {
  const tokens = tokenize(input)
  let pos = 0

  function peek(): Token {
    return tokens[pos]!
  }
  function advance(): Token {
    return tokens[pos++]!
  }
  function expect(type: TokenType): Token {
    const tok = peek()
    if (tok.type !== type) {
      throw new Error(`Expected ${TokenType[type]} but got '${tok.value}' at position ${tok.pos}`)
    }
    return advance()
  }

  // --- Precedence levels ---

  function parseExpr(): Expr {
    return parseOr()
  }

  function parseOr(): Expr {
    let left = parseAnd()
    while (peek().type === TokenType.Or) {
      advance()
      left = { type: 'binary', op: '||', left, right: parseAnd() }
    }
    return left
  }

  function parseAnd(): Expr {
    let left = parseEquality()
    while (peek().type === TokenType.And) {
      advance()
      left = { type: 'binary', op: '&&', left, right: parseEquality() }
    }
    return left
  }

  function parseEquality(): Expr {
    let left = parseComparison()
    while (peek().type === TokenType.Eq || peek().type === TokenType.Neq) {
      const op = advance().value
      left = { type: 'binary', op, left, right: parseComparison() }
    }
    return left
  }

  function parseComparison(): Expr {
    let left = parseStringOp()
    while (
      peek().type === TokenType.Lt ||
      peek().type === TokenType.Gt ||
      peek().type === TokenType.Lte ||
      peek().type === TokenType.Gte
    ) {
      const op = advance().value
      left = { type: 'binary', op, left, right: parseStringOp() }
    }
    return left
  }

  function parseStringOp(): Expr {
    let left = parseAdditive()
    while (peek().type === TokenType.Ident && (peek().value === 'contains' || peek().value === 'matches')) {
      const op = advance().value
      left = { type: 'binary', op, left, right: parseAdditive() }
    }
    return left
  }

  function parseAdditive(): Expr {
    let left = parseMultiplicative()
    while (peek().type === TokenType.Plus || peek().type === TokenType.Minus) {
      const op = advance().value
      left = { type: 'binary', op, left, right: parseMultiplicative() }
    }
    return left
  }

  function parseMultiplicative(): Expr {
    let left = parseUnary()
    while (peek().type === TokenType.Star || peek().type === TokenType.Slash) {
      const op = advance().value
      left = { type: 'binary', op, left, right: parseUnary() }
    }
    return left
  }

  function parseUnary(): Expr {
    if (peek().type === TokenType.Not) {
      advance()
      return { type: 'unary', op: '!', operand: parseUnary() }
    }
    if (peek().type === TokenType.Minus) {
      advance()
      return { type: 'unary', op: '-', operand: parseUnary() }
    }
    return parsePrimary()
  }

  function parsePrimary(): Expr {
    const tok = peek()

    // Number literal
    if (tok.type === TokenType.Number) {
      advance()
      return { type: 'number', value: parseFloat(tok.value) }
    }

    // String literal
    if (tok.type === TokenType.String) {
      advance()
      return { type: 'string', value: tok.value }
    }

    // Grouped expression
    if (tok.type === TokenType.LParen) {
      advance()
      const expr = parseExpr()
      expect(TokenType.RParen)
      return expr
    }

    // Identifier → keyword / function call / variable path
    if (tok.type === TokenType.Ident) {
      if (tok.value === 'true') {
        advance()
        return { type: 'boolean', value: true }
      }
      if (tok.value === 'false') {
        advance()
        return { type: 'boolean', value: false }
      }
      if (tok.value === 'null') {
        advance()
        return { type: 'null' }
      }

      advance()

      // Function call: ident '(' args ')'
      if (peek().type === TokenType.LParen) {
        advance()
        const args: Expr[] = []
        if (peek().type !== TokenType.RParen) {
          args.push(parseExpr())
          while (peek().type === TokenType.Comma) {
            advance()
            args.push(parseExpr())
          }
        }
        expect(TokenType.RParen)
        return { type: 'call', name: tok.value, args }
      }

      // Variable path: ident ('.' ident)*
      const path = [tok.value]
      while (peek().type === TokenType.Dot) {
        advance()
        path.push(expect(TokenType.Ident).value)
      }
      return { type: 'variable', path }
    }

    throw new Error(`Unexpected token '${tok.value}' at position ${tok.pos}`)
  }

  const result = parseExpr()
  if (peek().type !== TokenType.EOF) {
    throw new Error(`Unexpected token '${peek().value}' at position ${peek().pos}`)
  }
  return result
}
