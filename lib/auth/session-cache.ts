import type { AuthUser, RemoteSubscriptionInfo } from '@/lib/api/filter-server'

const AUTH_USER_CACHE_KEY = 'tf:cached-auth-user'
const SUBSCRIPTION_CACHE_KEY = 'tf:cached-subscription'

interface CachedSubscriptionPayload {
  userId: string
  data: RemoteSubscriptionInfo
}

export function getCachedAuthUser(): AuthUser | undefined {
  try {
    const raw = localStorage.getItem(AUTH_USER_CACHE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<AuthUser>
    if (typeof parsed?.id !== 'string' || typeof parsed?.email !== 'string') return undefined
    return parsed as AuthUser
  } catch {
    return undefined
  }
}

export function setCachedAuthUser(user: AuthUser | null): void {
  try {
    if (!user) {
      localStorage.removeItem(AUTH_USER_CACHE_KEY)
    } else {
      localStorage.setItem(AUTH_USER_CACHE_KEY, JSON.stringify(user))
    }
  } catch {
    // ignore storage errors
  }
}

export function getCachedSubscription(userId: string | undefined): RemoteSubscriptionInfo | undefined {
  if (!userId) return undefined
  try {
    const raw = localStorage.getItem(SUBSCRIPTION_CACHE_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as Partial<CachedSubscriptionPayload>
    if (parsed?.userId !== userId || !parsed?.data || typeof parsed.data.isPro !== 'boolean') {
      return undefined
    }
    return parsed.data
  } catch {
    return undefined
  }
}

export function setCachedSubscription(userId: string, data: RemoteSubscriptionInfo | null): void {
  try {
    if (!data) {
      localStorage.removeItem(SUBSCRIPTION_CACHE_KEY)
    } else {
      const payload: CachedSubscriptionPayload = { userId, data }
      localStorage.setItem(SUBSCRIPTION_CACHE_KEY, JSON.stringify(payload))
    }
  } catch {
    // ignore storage errors
  }
}

export function clearSessionCache(): void {
  try {
    localStorage.removeItem(AUTH_USER_CACHE_KEY)
    localStorage.removeItem(SUBSCRIPTION_CACHE_KEY)
  } catch {
    // ignore storage errors
  }
}
