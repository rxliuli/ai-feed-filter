export const PUBLISH_MIN_ACCOUNT_AGE_DAYS = 90
export const PUBLISH_MIN_FOLLOWERS = 20

export interface TwitterAccountInfo {
  createdAt: string
  followersCount: number
}

export function parseTwitterAccountInfo(scriptText: string): TwitterAccountInfo | null {
  if (!scriptText.includes('__INITIAL_STATE__')) return null
  const createdAtMatch = scriptText.match(/"created_at":"([^"]+)"/)
  const followersMatch = scriptText.match(/"followers_count":(\d+)/)
  if (!createdAtMatch?.[1] || !followersMatch?.[1]) return null
  return {
    createdAt: createdAtMatch[1],
    followersCount: Number(followersMatch[1]),
  }
}

export function getTwitterAccountInfo(): TwitterAccountInfo | null {
  const scripts = document.querySelectorAll('script[nonce]')
  for (const script of scripts) {
    const text = script.textContent
    if (!text) continue
    const info = parseTwitterAccountInfo(text)
    if (info) return info
  }
  return null
}

export function checkPublishEligibilityFromInfo(info: TwitterAccountInfo | null): string | null {
  if (!info) return null
  const ageDays = (Date.now() - new Date(info.createdAt).getTime()) / (1000 * 60 * 60 * 24)
  if (ageDays < PUBLISH_MIN_ACCOUNT_AGE_DAYS) {
    return `Your Twitter account must be at least ${PUBLISH_MIN_ACCOUNT_AGE_DAYS} days old to publish rules (current: ${Math.floor(ageDays)} days).`
  }
  if (info.followersCount < PUBLISH_MIN_FOLLOWERS) {
    return `Your Twitter account must have at least ${PUBLISH_MIN_FOLLOWERS} followers to publish rules (current: ${info.followersCount}).`
  }
  return null
}

export function checkPublishEligibility(): string | null {
  return checkPublishEligibilityFromInfo(getTwitterAccountInfo())
}
