/** Shared captured Twitter auth headers — runs in MAIN world content script, used by any
 * module that calls x.com's own API directly (block.ts, about-account.ts). */

let capturedAuth: string | null = null

/** Called from Vista middleware in filter.content.ts to capture the Bearer token from any outgoing request */
export function captureAuth(authorization: string) {
  capturedAuth = authorization
}

export function getAuth(): string | null {
  return capturedAuth
}

export function getCsrfToken(): string {
  const match = document.cookie.match(/(?:^|;\s*)ct0=([^;]*)/)
  return match?.[1] ? decodeURIComponent(match[1]) : ''
}
