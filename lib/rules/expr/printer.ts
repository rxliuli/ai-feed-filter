import type { Expr } from './types'

// Higher number = tighter binding. Matches parser precedence.
const BINARY_PREC: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '>': 4,
  '<=': 4,
  '>=': 4,
  contains: 5,
  matches: 5,
  '+': 6,
  '-': 6,
  '*': 7,
  '/': 7,
}

function escapeString(s: string): string {
  // Only escape \ when followed by \ or " (or at end of string, where it
  // would merge with the closing quote).  This keeps regex patterns like
  // \d, \w, \s readable while still round-tripping correctly.
  return s.replace(/\\(?=[\\"]|$)/g, '\\\\').replace(/"/g, '\\"')
}

function printExpr(expr: Expr): string {
  switch (expr.type) {
    case 'number':
      return String(expr.value)
    case 'string':
      return `"${escapeString(expr.value)}"`
    case 'boolean':
      return expr.value ? 'true' : 'false'
    case 'null':
      return 'null'
    case 'variable':
      return expr.path.join('.')
    case 'call':
      return `${expr.name}(${expr.args.map(printExpr).join(', ')})`
    case 'unary': {
      // Any binary operand has lower precedence than unary → needs parens.
      if (expr.operand.type === 'binary') {
        return `${expr.op}(${printExpr(expr.operand)})`
      }
      return `${expr.op}${printExpr(expr.operand)}`
    }
    case 'binary': {
      const myPrec = BINARY_PREC[expr.op] ?? 0
      return `${printOperand(expr.left, myPrec, 'left')} ${expr.op} ${printOperand(expr.right, myPrec, 'right')}`
    }
  }
}

function printOperand(child: Expr, parentPrec: number, side: 'left' | 'right'): string {
  const s = printExpr(child)
  if (child.type !== 'binary') return s
  const childPrec = BINARY_PREC[child.op] ?? 0
  // All binary operators in this language are left-associative:
  //   - left child: parens only when strictly lower precedence
  //   - right child: parens when lower OR equal precedence (default grouping
  //     is left, so `a - (b - c)` needs the parens to survive reprinting)
  const needsParens = side === 'left' ? childPrec < parentPrec : childPrec <= parentPrec
  return needsParens ? `(${s})` : s
}

/**
 * Print an AST back to source, JS-style:
 *   - Spaces around binary operators, no space after unary ops
 *   - `a.b.c` with no spaces, `fn(x, y)` with space after comma
 *   - Parens only where precedence requires them
 *   - Top-level `||` chain: each branch on its own line, joined with `\n|| `
 *     (everything else stays inline)
 */
export function print(expr: Expr): string {
  if (expr.type === 'binary' && expr.op === '||') {
    const branches: Expr[] = []
    const collect = (e: Expr) => {
      if (e.type === 'binary' && e.op === '||') {
        collect(e.left)
        collect(e.right)
      } else {
        branches.push(e)
      }
    }
    collect(expr)
    return branches.map(printExpr).join('\n|| ')
  }
  return printExpr(expr)
}
