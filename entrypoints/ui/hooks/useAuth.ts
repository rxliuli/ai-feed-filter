import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { getToken, setToken, clearToken } from '@/lib/auth/token'
import { clearSessionCache, getCachedAuthUser, setCachedAuthUser } from '@/lib/auth/session-cache'
import { notifyChange } from '@/lib/storage'
import { clearCachedAiUsage, disableAllAiTopicsIfNoByok } from '@/lib/ai/settings'
import { demotePublishedRulesOnLogout, importPublishedRulesOnLogin } from '@/lib/sync'
import * as api from '@/lib/api/filter-server'

export function useAuth() {
  const queryClient = useQueryClient()

  const { data: user, isLoading } = useQuery({
    queryKey: ['auth-user'],
    initialData: () => getCachedAuthUser(),
    initialDataUpdatedAt: 0,
    queryFn: async () => {
      const token = await getToken()
      if (!token) {
        clearSessionCache()
        const [demoted, aiDisabled] = await Promise.all([demotePublishedRulesOnLogout(), disableAllAiTopicsIfNoByok()])
        if (demoted > 0) {
          notifyChange().catch(() => {})
          queryClient.invalidateQueries({ queryKey: ['rules'] })
          queryClient.invalidateQueries({ queryKey: ['subscribed-ids'] })
        }
        if (aiDisabled) {
          notifyChange('ai').catch(() => {})
          queryClient.invalidateQueries({ queryKey: ['ai-settings'] })
        }
        return null
      }
      try {
        const me = await api.getMe()
        setCachedAuthUser(me)
        return me
      } catch (err) {
        // Only clear the token on a definitive auth failure. Network blips,
        // 5xx, parse errors etc. must not silently log the user out.
        if (err instanceof api.ApiError && err.status === 401) {
          await clearToken()
          clearSessionCache()
          await clearCachedAiUsage()
          const [demoted, aiDisabled] = await Promise.all([
            demotePublishedRulesOnLogout(),
            disableAllAiTopicsIfNoByok(),
          ])
          notifyChange('ai').catch(() => {})
          queryClient.invalidateQueries({ queryKey: ['ai-usage'] })
          if (aiDisabled) {
            queryClient.invalidateQueries({ queryKey: ['ai-settings'] })
          }
          if (demoted > 0) {
            notifyChange().catch(() => {})
            queryClient.invalidateQueries({ queryKey: ['rules'] })
            queryClient.invalidateQueries({ queryKey: ['subscribed-ids'] })
          }
          return null
        }
        throw err
      }
    },
    retry: 1,
    staleTime: 5 * 60_000,
  })

  const sendCodeMutation = useMutation({
    mutationFn: (email: string) => api.sendCode(email),
  })

  const loginMutation = useMutation({
    mutationFn: async ({ email, code }: { email: string; code: string }) => {
      const result = await api.verifyCode(email, code)
      await setToken(result.token)
      setCachedAuthUser(result.user)
      return result.user
    },
    onSuccess: (signedInUser) => {
      queryClient.setQueryData(['auth-user'], signedInUser)
      queryClient.invalidateQueries({ queryKey: ['auth-user'] })
      queryClient.invalidateQueries({ queryKey: ['billing-subscription'] })
      clearCachedAiUsage().catch(() => {})
      notifyChange('ai').catch(() => {})
      queryClient.invalidateQueries({ queryKey: ['ai-usage'] })
      importPublishedRulesOnLogin()
        .then(({ imported, promoted, demoted }) => {
          if (imported > 0 || promoted > 0 || demoted > 0) {
            notifyChange().catch(() => {})
            queryClient.invalidateQueries({ queryKey: ['rules'] })
            queryClient.invalidateQueries({ queryKey: ['subscribed-ids'] })
          }
          if (imported > 0) {
            toast.success(`Signed in · Imported ${imported} published rule(s)`)
          } else {
            toast.success('Signed in')
          }
        })
        .catch(() => {
          toast.success('Signed in')
        })
    },
  })

  const logoutMutation = useMutation({
    mutationFn: async () => {
      try {
        await api.logout()
      } catch {
        // ignore logout errors
      }
      await clearToken()
      clearSessionCache()
      await clearCachedAiUsage()
      const [demoted, aiDisabled] = await Promise.all([demotePublishedRulesOnLogout(), disableAllAiTopicsIfNoByok()])
      return { demoted, aiDisabled }
    },
    onSuccess: ({ demoted, aiDisabled }) => {
      queryClient.setQueryData(['auth-user'], null)
      queryClient.removeQueries({ queryKey: ['billing-subscription'] })
      notifyChange('ai').catch(() => {})
      queryClient.invalidateQueries({ queryKey: ['ai-usage'] })
      if (aiDisabled) {
        queryClient.invalidateQueries({ queryKey: ['ai-settings'] })
      }
      if (demoted > 0) {
        notifyChange().catch(() => {})
        queryClient.invalidateQueries({ queryKey: ['rules'] })
        queryClient.invalidateQueries({ queryKey: ['subscribed-ids'] })
      }
    },
  })

  const updateDisplayNameMutation = useMutation({
    mutationFn: (displayName: string) => api.updateDisplayName(displayName),
    onSuccess: (updated) => {
      setCachedAuthUser(updated)
      queryClient.setQueryData(['auth-user'], updated)
      queryClient.invalidateQueries({ queryKey: ['recommended-rules'] })
    },
  })

  return {
    user: user ?? null,
    isLoading,
    sendCode: sendCodeMutation,
    login: loginMutation,
    logout: logoutMutation,
    updateDisplayName: updateDisplayNameMutation,
  }
}
