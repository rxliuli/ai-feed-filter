/**
 * Debug logging, enabled when the current URL contains a `tf-debug` query param
 * (e.g. `https://x.com/home?tf-debug` or `...?tf-debug=1`). When disabled every
 * call is a no-op, so it's safe to leave these calls in production code.
 *
 * Usage:
 *   debug.log('Matched rule ...')      → [tf] (orange)
 *   debug.ns('api')('intercepted', t)  → [tf][api] (green)
 *   debug.ns('match')('...')           → [tf][match] (blue)
 *   debug.ns('skip')('...')            → [tf][skip] (gray)
 *   debug.warn('schema drift', err)
 *
 * Note: x.com is an SPA — the flag is read once at startup, so refresh the page
 * (with `?tf-debug` in the URL) to enable/disable it.
 */

const enabled = typeof location !== 'undefined' && new URLSearchParams(location.search).has('tf-debug')

// Per-namespace prefix colors so log types are distinguishable at a glance.
const NS_COLORS: Record<string, string> = {
  api: '#4caf50', // green — intercepted tweet data
  match: '#2196f3', // blue — rule evaluation results
  skip: '#9e9e9e', // gray — whitelist skips (own tweets / followed users)
}

function makeLog(prefix: string, method: 'log' | 'warn' | 'error' = 'log', color?: string) {
  if (!enabled) return () => {}
  // warn/error keep their native console styling (yellow/red).
  if (method !== 'log' || !color) return (...args: unknown[]) => console[method](prefix, ...args)
  // Color only the prefix via %c; message and object args render normally.
  return (...args: unknown[]) => console.log(`%c${prefix}`, `color:${color};font-weight:bold`, ...args)
}

export const debug = {
  enabled,
  log: makeLog('[tf]', 'log', '#ff9800'), // orange — matched rules, most interesting
  warn: makeLog('[tf]', 'warn'),
  error: makeLog('[tf]', 'error'),
  /** Namespaced logger, e.g. debug.ns('api')('parsed', tweet) → [tf][api] */
  ns: (name: string) => makeLog(`[tf][${name}]`, 'log', NS_COLORS[name]),
}
