/**
 * Masks an email address for UI display to avoid exposing the full address
 * during screenshots or screen recordings.
 *
 * - Normal local part (length >= 3): keep first 2 characters + `***` + `@<domain>`
 * - Short local part (length 1 or 2): keep first 1 character + `***` + `@<domain>`
 * - Edge cases (empty, whitespace, missing `@`): handled safely without throwing
 */
export function maskEmail(email: string): string {
  const trimmed = email.trim()
  if (!trimmed) return ''

  const atIndex = trimmed.lastIndexOf('@')
  if (atIndex === -1) {
    const chars = Array.from(trimmed)
    const visibleLen = chars.length >= 3 ? 2 : 1
    return `${chars.slice(0, visibleLen).join('')}***`
  }

  const local = trimmed.slice(0, atIndex)
  const domain = trimmed.slice(atIndex + 1)

  if (!local) {
    return `***@${domain}`
  }

  const localChars = Array.from(local)
  const visibleLen = localChars.length >= 3 ? 2 : 1
  return `${localChars.slice(0, visibleLen).join('')}***@${domain}`
}
