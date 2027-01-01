export enum TokenType {
  Number,
  String,
  Ident,
  Plus,
  Minus,
  Star,
  Slash,
  Eq,
  Neq,
  Lt,
  Gt,
  Lte,
  Gte,
  And,
  Or,
  Not,
  LParen,
  RParen,
  Comma,
  Dot,
  EOF,
}

export interface Token {
  type: TokenType
  value: string
  pos: number
}

export function tokenize(input: string): Token[] {
  const tokens: Token[] = []
  let pos = 0

  while (pos < input.length) {
    const ch = input[pos]!
    // skip whitespace
    if (/\s/.test(ch)) {
      pos++
      continue
    }

    const start = pos

    // numbers
    if (/\d/.test(ch) || (ch === '.' && pos + 1 < input.length && /\d/.test(input[pos + 1]!))) {
      while (pos < input.length && /[\d.]/.test(input[pos]!)) pos++
      tokens.push({ type: TokenType.Number, value: input.slice(start, pos), pos: start })
      continue
    }

    // strings (single or double quotes, with escape support for \\ and matching quote)
    if (ch === '"' || ch === "'") {
      const quote = ch
      pos++
      let value = ''
      while (pos < input.length && input[pos] !== quote) {
        if (input[pos] === '\\' && pos + 1 < input.length) {
          const next = input[pos + 1]
          if (next === '\\' || next === quote) {
            value += next
            pos += 2
            continue
          }
        }
        value += input[pos]
        pos++
      }
      if (pos >= input.length) throw new Error(`Unterminated string at position ${start}`)
      pos++ // closing quote
      tokens.push({ type: TokenType.String, value, pos: start })
      continue
    }

    // identifiers and keywords
    if (/[a-zA-Z_]/.test(ch)) {
      while (pos < input.length && /[a-zA-Z0-9_]/.test(input[pos]!)) pos++
      tokens.push({ type: TokenType.Ident, value: input.slice(start, pos), pos: start })
      continue
    }

    // two-char operators
    if (pos + 1 < input.length) {
      const two = input.slice(pos, pos + 2)
      if (two === '==') {
        tokens.push({ type: TokenType.Eq, value: '==', pos })
        pos += 2
        continue
      }
      if (two === '!=') {
        tokens.push({ type: TokenType.Neq, value: '!=', pos })
        pos += 2
        continue
      }
      if (two === '<=') {
        tokens.push({ type: TokenType.Lte, value: '<=', pos })
        pos += 2
        continue
      }
      if (two === '>=') {
        tokens.push({ type: TokenType.Gte, value: '>=', pos })
        pos += 2
        continue
      }
      if (two === '&&') {
        tokens.push({ type: TokenType.And, value: '&&', pos })
        pos += 2
        continue
      }
      if (two === '||') {
        tokens.push({ type: TokenType.Or, value: '||', pos })
        pos += 2
        continue
      }
    }

    // single-char operators and delimiters
    switch (ch) {
      case '+':
        tokens.push({ type: TokenType.Plus, value: '+', pos })
        pos++
        continue
      case '-':
        tokens.push({ type: TokenType.Minus, value: '-', pos })
        pos++
        continue
      case '*':
        tokens.push({ type: TokenType.Star, value: '*', pos })
        pos++
        continue
      case '/':
        tokens.push({ type: TokenType.Slash, value: '/', pos })
        pos++
        continue
      case '<':
        tokens.push({ type: TokenType.Lt, value: '<', pos })
        pos++
        continue
      case '>':
        tokens.push({ type: TokenType.Gt, value: '>', pos })
        pos++
        continue
      case '!':
        tokens.push({ type: TokenType.Not, value: '!', pos })
        pos++
        continue
      case '(':
        tokens.push({ type: TokenType.LParen, value: '(', pos })
        pos++
        continue
      case ')':
        tokens.push({ type: TokenType.RParen, value: ')', pos })
        pos++
        continue
      case ',':
        tokens.push({ type: TokenType.Comma, value: ',', pos })
        pos++
        continue
      case '.':
        tokens.push({ type: TokenType.Dot, value: '.', pos })
        pos++
        continue
    }

    throw new Error(`Unexpected character '${ch}' at position ${pos}`)
  }

  tokens.push({ type: TokenType.EOF, value: '', pos })
  return tokens
}
