import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import * as api from '@/lib/api/filter-server'
import { getCachedSubscription, setCachedSubscription } from '@/lib/auth/session-cache'
import { useAuth } from './useAuth'

export type BillingInterval = 'monthly' | 'yearly'

export const SUBSCRIPTION_QUERY_KEY = ['billing-subscription'] as const
const MIN_AUTO_REFRESH_INTERVAL_MS = 3_000

export function useSubscription() {
  const qc = useQueryClient()
  const { user } = useAuth()

  const query = useQuery({
    queryKey: SUBSCRIPTION_QUERY_KEY,
    enabled: Boolean(user),
    initialData: () => getCachedSubscription(user?.id),
    initialDataUpdatedAt: 0,
    // Always fetch fresh entitlements from Extport on open / invalidation so Options and
    // Side Panel immediately reflect recent purchases and refresh the server D1 cache.
    queryFn: async () => {
      const data = await api.getSubscription(true)
      if (user?.id) {
        setCachedSubscription(user.id, data)
      }
      return data
    },
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: 1,
  })

  const refreshMutation = useMutation({
    mutationFn: async () => {
      const data = await api.getSubscription(true)
      if (user?.id) {
        setCachedSubscription(user.id, data)
      }
      return data
    },
    onSuccess: (data) => {
      qc.setQueryData(SUBSCRIPTION_QUERY_KEY, data)
      qc.invalidateQueries({ queryKey: ['ai-usage'] })
    },
  })

  const checkoutMutation = useMutation({
    mutationFn: async (interval: BillingInterval = 'monthly') => {
      return api.createCheckoutSession({ interval })
    },
    onSuccess: (res) => {
      window.open(res.url, '_blank', 'noopener,noreferrer')
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to start checkout')
    },
  })

  const portalMutation = useMutation({
    mutationFn: () => api.createBillingPortalSession(),
    onSuccess: (res) => {
      window.open(res.url, '_blank', 'noopener,noreferrer')
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : 'Failed to open billing portal')
    },
  })

  const subscription = user ? (query.data ?? null) : null
  const isPro = Boolean(subscription?.isPro)

  return {
    subscription,
    isPro,
    isLoading: Boolean(user) && query.isLoading,
    refresh: () => refreshMutation.mutateAsync(),
    isRefreshing: refreshMutation.isPending || (query.isFetching && !query.isLoading),
    startCheckout: (interval: BillingInterval = 'monthly') => checkoutMutation.mutate(interval),
    startCheckoutAsync: (interval: BillingInterval = 'monthly') => checkoutMutation.mutateAsync(interval),
    isStartingCheckout: checkoutMutation.isPending,
    openPortal: () => portalMutation.mutate(),
    isOpeningPortal: portalMutation.isPending,
  }
}

/**
 * Mount once at the root shell (Options / Side Panel) so returning to the tab or
 * focusing the window automatically force-refreshes subscription status from Extport.
 */
export function useSubscriptionAutoSync() {
  const qc = useQueryClient()
  const { user } = useAuth()
  const { subscription } = useSubscription()
  const prevIsProRef = useRef<boolean | null>(null)
  const prevUserIdRef = useRef<string | null>(null)

  useEffect(() => {
    const userId = user?.id ?? null
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId
      prevIsProRef.current = null
    }
    if (!userId || !subscription) return

    const prev = prevIsProRef.current
    if (prev !== null && prev !== subscription.isPro) {
      qc.invalidateQueries({ queryKey: ['ai-usage'] })
      if (!prev && subscription.isPro) {
        toast.success('Pro subscription is active!')
      }
    }
    prevIsProRef.current = subscription.isPro
  }, [user?.id, subscription?.isPro, qc])

  useEffect(() => {
    if (!user) return

    const triggerRefresh = () => {
      const state = qc.getQueryState(SUBSCRIPTION_QUERY_KEY)
      if (state?.fetchStatus === 'fetching') return
      const lastUpdated = state?.dataUpdatedAt ?? 0
      if (Date.now() - lastUpdated < MIN_AUTO_REFRESH_INTERVAL_MS) return
      void qc.refetchQueries({ queryKey: SUBSCRIPTION_QUERY_KEY })
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        triggerRefresh()
      }
    }

    const onFocus = () => {
      triggerRefresh()
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onFocus)
    }
  }, [user?.id, qc])
}
