import { useQuery, useInfiniteQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import {
  getMergedRules,
  getRuleScreenNames,
  forEachRuleScreenNameChunk,
  streamImportRule,
  setRuleConfig,
  addCustomRule,
  updateCustomRule,
  deleteCustomRule,
  addSubscribedRule,
  getSubscribedRemoteIds,
  markAsPublished,
  convertToLocal,
} from '@/lib/db'
import {
  exportTfRuleBlob,
  parseTfRuleHeader,
  parseTfRuleStream,
  TFRULE_FORMAT_VERSION,
  type TfRuleHeader,
} from '@/lib/tfrule'
import { fileSave, isIOS } from '@/lib/file-save'
import { notifyChange } from '@/lib/storage'
import type { CustomRule, FilterAction, FilterRule, RuleConfig } from '@/lib/rules/types'
import { filterRecommendedRules, resolveRemotePlatform } from '@/lib/rules/remote-filter'
import { ACTIVE_PLATFORMS, PLATFORM_META, isActivePlatform, type ActivePlatformId } from '@/lib/sites/types'
import { PlatformIcon } from '../components/PlatformIcon'
import { validate, formatExpr } from '@/lib/rules/expr'
import { conditionUsesSignalFields } from '@/lib/signals/detect'
import { ensureSignalConsent, SignalConsentDeclinedError } from '@/lib/signals/consent'
import { useConfirm } from '@/components/ui/alert-dialog'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogFooter,
} from '@/components/ui/responsive-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu'
import {
  PlusIcon,
  TrashIcon,
  UploadIcon,
  ShareIcon,
  UsersIcon,
  XIcon,
  SearchIcon,
  DownloadIcon,
  LinkIcon,
  CloudUploadIcon,
  CloudOffIcon,
  Link2OffIcon,
  LoaderIcon,
  MoreVerticalIcon,
  ArrowUpRightIcon,
  PencilIcon,
  EyeIcon,
  CloudIcon,
  ChevronDownIcon,
  CheckIcon,
} from 'lucide-react'
import { Progress } from '@/components/ui/progress'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Papa from 'papaparse'
import { toast } from 'sonner'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ulid } from 'ulid'
import { syncRules, syncSingleRule } from '@/lib/sync'
import { useMount } from '@/lib/hooks/useMount'
import * as api from '@/lib/api/filter-server'
import type { RemoteRule } from '@/lib/api/filter-server'
import { useAuth } from '@/entrypoints/ui/hooks/useAuth'
import { getEnabledPlatforms, getCachedTwitterAccount } from '@/lib/settings'

async function getCurrentScreenName(): Promise<string | undefined> {
  const cached = await getCachedTwitterAccount()
  return cached?.screenName
}

function AuthorBadge({
  authorScreenName,
  authorName,
  prefix,
  className,
}: {
  authorScreenName?: string | null
  authorName?: string | null
  prefix?: string
  className?: string
}) {
  if (authorScreenName) {
    return (
      <span className={className}>
        {prefix}
        <a
          href={`https://x.com/${authorScreenName}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 dark:text-blue-400 hover:underline truncate"
        >
          @{authorScreenName}
        </a>
      </span>
    )
  }
  if (authorName) {
    return (
      <span className={className ?? 'text-muted-foreground truncate'}>
        {prefix}
        {authorName}
      </span>
    )
  }
  return null
}

function compactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  return String(n)
}

function formatActionLabel(action: string | undefined): string {
  if (action === 'mark') return 'collapse'
  return action ?? ''
}

function screenNamesDiffer(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return true
  const set = new Set(a)
  for (const s of b) if (!set.has(s)) return true
  return false
}

function renderProgressToast(
  toastId: string,
  options: { title: string; subtitle?: string; pct?: number; onCancel?: () => void },
) {
  toast.loading(options.title, {
    id: toastId,
    duration: Infinity,
    description:
      options.pct !== undefined ? (
        <div className="w-full space-y-1.5 mt-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
            <span className="truncate">{options.subtitle ?? ''}</span>
            <span className="shrink-0 ml-2">{options.pct}%</span>
          </div>
          <Progress value={options.pct} />
        </div>
      ) : (
        options.subtitle
      ),
    action: options.onCancel
      ? {
          label: 'Cancel',
          onClick: options.onCancel,
        }
      : undefined,
  })
}

export function RulesPage({
  subscribeRemoteId,
  onConsumeSubscribeRemoteId,
}: {
  subscribeRemoteId?: string | null
  onConsumeSubscribeRemoteId?: () => void
} = {}) {
  const queryClient = useQueryClient()
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [platformFilter, setPlatformFilter] = useState<'all' | ActivePlatformId>('all')
  const [showDisabledSiteRules, setShowDisabledSiteRules] = useState(false)

  const { data: enabledPlatforms } = useQuery({
    queryKey: ['enabled-platforms'],
    queryFn: getEnabledPlatforms,
  })

  const enabledPlatformList = useMemo(
    () => ACTIVE_PLATFORMS.filter((id) => enabledPlatforms?.[id] ?? true),
    [enabledPlatforms],
  )
  const enabledPlatformSet = useMemo(() => new Set<string>(enabledPlatformList), [enabledPlatformList])

  useEffect(() => {
    if (platformFilter !== 'all' && !enabledPlatformSet.has(platformFilter)) {
      setPlatformFilter('all')
    }
  }, [platformFilter, enabledPlatformSet])

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 300)
    return () => clearTimeout(t)
  }, [searchQuery])

  const { data: rules = [], isLoading } = useQuery({
    queryKey: ['rules'],
    queryFn: getMergedRules,
  })

  // Sync subscribed/published rules from remote on panel open
  useEffect(() => {
    syncRules(true)
      .then((updated) => {
        if (updated) {
          queryClient.invalidateQueries({ queryKey: ['rules'] })
          notifyChange()
        }
      })
      .catch(() => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const PAGE_SIZE = 20

  const {
    data: remoteData,
    isFetching: isSearching,
    fetchNextPage: fetchNextSearchPage,
    hasNextPage: hasNextSearchPage,
    isFetchingNextPage: isFetchingNextSearchPage,
  } = useInfiniteQuery({
    queryKey: ['remote-rules', debouncedQuery],
    queryFn: ({ pageParam = 0 }) => api.searchRules(debouncedQuery, PAGE_SIZE, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage, _allPages, lastPageParam) =>
      lastPage.length === PAGE_SIZE ? lastPageParam + PAGE_SIZE : undefined,
    enabled: debouncedQuery.length > 0,
    placeholderData: keepPreviousData,
  })
  const remoteResults = useMemo(() => remoteData?.pages.flat() ?? [], [remoteData])

  const { data: recommendedRules = [] } = useQuery({
    queryKey: ['recommended-rules', platformFilter],
    queryFn: () => api.getRecommendedRules(platformFilter === 'all' ? undefined : platformFilter),
  })

  const localByRemoteId = useMemo(() => {
    const map = new Map<string, FilterRule>()
    for (const r of rules) {
      if (r.source?.remoteId && (r.source.type === 'subscribed' || r.source.type === 'published')) {
        map.set(r.source.remoteId, r)
      }
    }
    return map
  }, [rules])

  const filteredRecommendedRules = useMemo(
    () =>
      filterRecommendedRules(recommendedRules, localByRemoteId, platformFilter).filter((r) =>
        enabledPlatformSet.has(r.platform ?? 'x'),
      ),
    [recommendedRules, localByRemoteId, platformFilter, enabledPlatformSet],
  )

  const enabledSiteRules = useMemo(
    () => rules.filter((r) => enabledPlatformSet.has(r.platform)),
    [rules, enabledPlatformSet],
  )
  const disabledSiteRules = useMemo(
    () => rules.filter((r) => !enabledPlatformSet.has(r.platform)),
    [rules, enabledPlatformSet],
  )

  const subscribedCount = useMemo(() => rules.filter((r) => r.source?.type === 'subscribed').length, [rules])

  async function handleUnsubscribeRule(rule: FilterRule) {
    if (
      await confirm({
        title: 'Unsubscribe Rule',
        description: `Are you sure you want to unsubscribe from "${rule.name}"? Local overrides and match stats for this rule will be removed.`,
        confirmText: 'Unsubscribe',
      })
    ) {
      if (user && rule.source?.remoteId) {
        api.unsubscribeRule(rule.source.remoteId).catch(() => {})
      }
      deleteMutation.mutate(rule.id)
    }
  }

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => setRuleConfig(id, { enabled }),
    onSuccess: async () => {
      await notifyChange()
      queryClient.invalidateQueries({ queryKey: ['rules'] })
    },
  })

  const actionOverrideMutation = useMutation({
    mutationFn: ({ id, actionOverride }: { id: string; actionOverride?: FilterAction }) =>
      setRuleConfig(id, { actionOverride }),
    onSuccess: async () => {
      await notifyChange()
      queryClient.invalidateQueries({ queryKey: ['rules'] })
    },
  })

  const deleteMutation = useMutation({
    mutationFn: deleteCustomRule,
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: ['rules'] })
      const previous = queryClient.getQueryData<FilterRule[]>(['rules'])
      queryClient.setQueryData<FilterRule[]>(['rules'], (old) => old?.filter((r) => r.id !== id))
      return { previous }
    },
    onError: (_err, _id, context) => {
      if (context?.previous) {
        queryClient.setQueryData(['rules'], context.previous)
      }
      toast.error('Failed to delete rule')
    },
    onSuccess: () => {
      notifyChange().catch(() => {})
      queryClient.invalidateQueries({ queryKey: ['rules'] })
      queryClient.invalidateQueries({ queryKey: ['subscribed-ids'] })
      toast.success('Rule deleted')
    },
  })

  const subscribeMutation = useMutation({
    mutationFn: async (remote: RemoteRule) => {
      const isOwner = Boolean(user && remote.authorId === user.id)
      const alreadyLocal = localByRemoteId.has(remote.id)
      if (!isOwner && !alreadyLocal && subscribedCount >= api.MAX_SUBSCRIBED_RULES) {
        throw new Error(
          `Subscribed rule limit reached (${api.MAX_SUBSCRIBED_RULES}). Unsubscribe from an existing rule first.`,
        )
      }
      const [detail, screenNames] = await Promise.all([api.getRuleDetail(remote.id), api.getRuleScreenNames(remote.id)])
      if (conditionUsesSignalFields(detail.condition)) {
        const acknowledged = await ensureSignalConsent(confirm)
        if (!acknowledged) throw new SignalConsentDeclinedError()
      }
      if (user && !isOwner) {
        try {
          await api.subscribeRule(remote.id)
        } catch (err) {
          if (err instanceof api.ApiError && err.status === 400) {
            // Reconcile stale server-side subscriptions from older versions that lacked DELETE /subscribe,
            // then retry once when local subscribed count is still under the limit.
            const localSubscribedRemoteIds = rules
              .filter((r) => r.source?.type === 'subscribed' && r.source.remoteId)
              .map((r) => r.source!.remoteId!)
              .slice(0, api.MAX_SUBSCRIBED_RULES)
            const synced = await api.syncSubscriptions(localSubscribedRemoteIds).catch(() => null)
            if (synced && synced.removed > 0) {
              await api.subscribeRule(remote.id)
            } else {
              throw err
            }
          }
        }
      }
      const rule: CustomRule = {
        id: ulid(),
        platform: resolveRemotePlatform(detail.platform),
        name: detail.name,
        description: detail.description ?? undefined,
        condition: detail.condition ?? undefined,
        action: (detail.action as FilterAction) || 'mark',
        screenNames: screenNames.length > 0 ? screenNames : undefined,
        source: {
          type: isOwner ? 'published' : 'subscribed',
          remoteId: remote.id,
          updatedAt: detail.updatedAt,
          authorScreenName: remote.authorScreenName || undefined,
          authorName: remote.authorName ?? undefined,
        },
      }
      const config: RuleConfig = { enabled: true }
      await addSubscribedRule(rule, config)
    },
    onError: (err) => {
      if (err instanceof SignalConsentDeclinedError) return
      toast.error(err instanceof Error ? err.message : 'Failed to subscribe to rule')
    },
    onSuccess: async () => {
      await notifyChange()
      queryClient.invalidateQueries({ queryKey: ['rules'] })
      queryClient.invalidateQueries({ queryKey: ['subscribed-ids'] })
    },
  })

  const { user, updateDisplayName } = useAuth()
  const [displayNameDialogRule, setDisplayNameDialogRule] = useState<FilterRule | null>(null)
  const [displayNameInput, setDisplayNameInput] = useState('')

  async function handleRequestPublish(rule: FilterRule) {
    if (user && !user.displayName) {
      const cached = await getCachedTwitterAccount()
      setDisplayNameInput(cached?.screenName ?? '')
      setDisplayNameDialogRule(rule)
      return
    }
    publishMutation.mutate(rule)
  }

  const publishMutation = useMutation({
    mutationFn: async (rule: FilterRule) => {
      const cachedAccount = await getCachedTwitterAccount()
      const screenNameCount = rule.screenNameCount ?? 0
      if (screenNameCount > api.MAX_SCREEN_NAMES_COUNT) {
        const msg =
          `Rule can't be published with more than ${api.MAX_SCREEN_NAMES_COUNT.toLocaleString()} users ` +
          `(current: ${screenNameCount.toLocaleString()}). Remove some users before publishing.`
        toast.error(msg, { duration: 5000 })
        throw new Error(msg)
      }

      const toastId = `publish-${rule.id}`
      const abortController = new AbortController()
      renderProgressToast(toastId, {
        title: `Publishing "${rule.name}"...`,
        subtitle: screenNameCount > 0 ? `${screenNameCount.toLocaleString()} users` : undefined,
        pct: screenNameCount > 0 ? 0 : undefined,
        onCancel: () => abortController.abort(),
      })

      try {
        const authorScreenName = !rule.platform || rule.platform === 'x' ? (cachedAccount?.screenName ?? '') : ''
        const result = await api.publishRule({
          platform: rule.platform,
          name: rule.name,
          description: rule.description,
          action: rule.action,
          condition: rule.condition,
          authorScreenName,
        })
        if (screenNameCount > 0) {
          const screenNames = await getRuleScreenNames(rule.id)
          await api.updateRuleScreenNames(result.id, screenNames, {
            onProgress: (p) => {
              renderProgressToast(toastId, {
                title: `Publishing "${rule.name}"...`,
                subtitle: `Uploading ${screenNameCount.toLocaleString()} users`,
                pct: Math.round(p * 100),
                onCancel: () => abortController.abort(),
              })
            },
            signal: abortController.signal,
          })
        }
        await markAsPublished(
          rule.id,
          result.id,
          result.updatedAt,
          result.authorScreenName,
          result.authorName ?? user?.displayName ?? undefined,
        )
        toast.success(`Published "${rule.name}"`, {
          id: toastId,
          description: undefined,
          action: undefined,
          duration: 4000,
        })
      } catch (err) {
        toast.error(`Publish failed: ${err instanceof Error ? err.message : String(err)}`, {
          id: toastId,
          description: undefined,
          action: undefined,
          duration: 5000,
        })
        throw err
      }
    },
    onSuccess: () => {
      notifyChange().catch(() => {})
      queryClient.invalidateQueries({ queryKey: ['rules'] })
      queryClient.invalidateQueries({ queryKey: ['subscribed-ids'] })
    },
  })

  const [pendingRuleActions, setPendingRuleActions] = useState<Record<string, string>>({})
  const setRulePending = useCallback((ruleId: string, label: string | null) => {
    setPendingRuleActions((prev) => {
      if (label === null) {
        const { [ruleId]: _, ...rest } = prev
        return rest
      }
      return { ...prev, [ruleId]: label }
    })
  }, [])

  const unpublishMutation = useMutation({
    mutationFn: async (rule: FilterRule) => {
      if (rule.source?.remoteId) {
        setRulePending(rule.id, 'Unpublishing...')
        try {
          await api.deleteRule(rule.source.remoteId)
          await convertToLocal(rule.source.remoteId)
        } finally {
          setRulePending(rule.id, null)
        }
      }
    },
    onSuccess: () => {
      notifyChange().catch(() => {})
      queryClient.invalidateQueries({ queryKey: ['rules'] })
      queryClient.invalidateQueries({ queryKey: ['subscribed-ids'] })
      toast.success('Rule unpublished')
    },
    onError: (err) => {
      toast.error(`Unpublish failed: ${err instanceof Error ? err.message : String(err)}`)
    },
  })

  const showRemote = searchQuery.length > 0
  const sentinelRef = useRef<HTMLDivElement>(null)

  // Infinite scroll observer
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    if (!showRemote) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return
        if (hasNextSearchPage && !isFetchingNextSearchPage) fetchNextSearchPage()
      },
      { threshold: 0 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [showRemote, hasNextSearchPage, isFetchingNextSearchPage, fetchNextSearchPage])

  const [addOpen, setAddOpen] = useState(false)
  const [editRule, setEditRule] = useState<FilterRule | null>(null)
  const [viewRule, setViewRule] = useState<FilterRule | null>(null)
  const [previewRemote, setPreviewRemote] = useState<RemoteRule | null>(null)
  const [syncingRuleId, setSyncingRuleId] = useState<string | null>(null)
  const importFileInputRef = useRef<HTMLInputElement>(null)
  const confirm = useConfirm()

  const importFileMutation = useMutation({
    mutationFn: async (file: File) => {
      const toastId = `import-${Date.now()}`
      try {
        const headText = await file.slice(0, 16 * 1024).text()
        const firstLine = headText.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ''
        const header = parseTfRuleHeader(firstLine)
        const id = header.id || ulid()
        const totalBytes = Math.max(1, file.size)

        let lastPct = -1
        let lastToastAt = 0
        renderProgressToast(toastId, {
          title: `Importing "${header.name}"...`,
          subtitle: '0 users',
          pct: 0,
        })

        let totalCount = 0
        await streamImportRule(
          {
            id,
            platform: header.platform ?? 'x',
            name: header.name,
            description: header.description,
            condition: header.condition,
            action: header.action,
          },
          { enabled: true },
          async (writeChunk) => {
            const res = await parseTfRuleStream(file.stream(), {
              onChunk: async (chunkIndex, names) => {
                await writeChunk(chunkIndex, names)
              },
              onProgress: (bytesRead, count) => {
                totalCount = count
                const pct = Math.min(100, Math.round((bytesRead / totalBytes) * 100))
                const now = performance.now()
                if (pct !== lastPct && (now - lastToastAt >= 120 || pct === 100)) {
                  lastPct = pct
                  lastToastAt = now
                  renderProgressToast(toastId, {
                    title: `Importing "${header.name}"...`,
                    subtitle: `${count.toLocaleString()} users`,
                    pct,
                  })
                }
              },
            })
            totalCount = res.screenNameCount
          },
        )

        toast.success(
          totalCount > 0
            ? `Imported "${header.name}" (${totalCount.toLocaleString()} users)`
            : `Imported "${header.name}"`,
          {
            id: toastId,
            description: undefined,
            duration: 4000,
          },
        )
        return { name: header.name, count: totalCount }
      } catch (err) {
        toast.error(`Import failed: ${err instanceof Error ? err.message : String(err)}`, {
          id: toastId,
          description: undefined,
          duration: 5000,
        })
        throw err
      }
    },
    onSuccess: () => {
      notifyChange().catch(() => {})
      queryClient.invalidateQueries({ queryKey: ['rules'] })
    },
  })

  const loadSubscribePreview = useCallback((remoteId: string) => {
    api
      .getRuleDetail(remoteId)
      .then((detail) => {
        setPreviewRemote(detail)
      })
      .catch(() => {
        toast.error('Failed to load shared rule')
      })
  }, [])

  // Auto-open subscribe preview when opened via share link (?subscribe=<remoteId>)
  useMount(() => {
    const params = new URLSearchParams(window.location.search)
    const remoteId = params.get('subscribe')
    if (!remoteId) return
    params.delete('subscribe')
    const cleanUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`
    window.history.replaceState(null, '', cleanUrl)
    loadSubscribePreview(remoteId)
  })

  // Also open subscribe preview when parent receives openSubscribeInOptions
  useEffect(() => {
    if (!subscribeRemoteId) return
    loadSubscribePreview(subscribeRemoteId)
    onConsumeSubscribeRemoteId?.()
  }, [subscribeRemoteId, loadSubscribePreview, onConsumeSubscribeRemoteId])

  async function handleEditRule(rule: FilterRule) {
    // For published rules, fetch latest from remote before opening editor
    if (rule.source?.type === 'published' && rule.source.remoteId) {
      if (!user) {
        toast.error('Your session has expired. Please sign in again.')
        return
      }
      setSyncingRuleId(rule.id)
      try {
        const updated = await syncSingleRule(rule.source.remoteId)
        if (updated) {
          // Re-read the rule from IDB to get fresh data
          const freshRules = await getMergedRules()
          const fresh = freshRules.find((r) => r.id === rule.id)
          if (fresh) {
            queryClient.invalidateQueries({ queryKey: ['rules'] })
            setEditRule(fresh)
            return
          }
        }
      } catch {
        // Fall through to open with local data
      } finally {
        setSyncingRuleId(null)
      }
    }
    setEditRule(rule)
  }

  async function handleExportRule(rule: FilterRule) {
    setRulePending(rule.id, 'Exporting...')
    try {
      const header: TfRuleHeader = {
        v: TFRULE_FORMAT_VERSION,
        platform: rule.platform,
        name: rule.name,
        ...(rule.description ? { description: rule.description } : {}),
        ...(rule.condition ? { condition: rule.condition } : {}),
        action: rule.action,
      }
      const blob = await exportTfRuleBlob(header, async (emit) => {
        await forEachRuleScreenNameChunk(rule.id, (names) => emit(names))
      })
      const slug =
        rule.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'rule'
      const filename = `${slug}.tfrule`
      const saved = await fileSave(blob, filename)
      if (saved) {
        toast.success(`Exported ${filename}`)
      }
    } catch (err) {
      toast.error(`Export failed: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setRulePending(rule.id, null)
    }
  }

  async function handleCopyShareLink(remoteId: string) {
    const url = `https://x.com/#tf-sub=${remoteId}`
    await navigator.clipboard.writeText(url)
    toast.success('Share link copied')
  }

  const MAX_CUSTOM_RULES = 10
  const localRuleCount = rules.filter((r) => !r.source || r.source.type === 'local').length
  const canAddRule = localRuleCount < MAX_CUSTOM_RULES

  if (isLoading) {
    return <div className="text-sm text-muted-foreground py-4">Loading rules...</div>
  }

  return (
    <div className="space-y-3">
      {/* Sticky header: search + action row (offset top-12 on mobile to sit cleanly below mobile header) */}
      <div className="sticky top-12 md:top-0 z-10 bg-background/95 backdrop-blur pb-3 space-y-3 -mx-3 px-3 sm:-mx-8 sm:px-8 pt-2 border-b">
        {/* Search */}
        <div className="relative">
          <SearchIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search shared rules..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
          />
        </div>

        {showRemote ? (
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">
              {isSearching && !isFetchingNextSearchPage ? 'Searching...' : `${remoteResults.length} results`}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setSearchQuery('')}>
              <XIcon className="h-4 w-4 mr-1" />
              Clear
            </Button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <Select value={platformFilter} onValueChange={(v) => setPlatformFilter(v as 'all' | ActivePlatformId)}>
                <SelectTrigger aria-label="Filter by site" className="w-auto min-w-[130px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All enabled sites ({enabledSiteRules.length})</SelectItem>
                  {enabledPlatformList.map((id) => (
                    <SelectItem key={id} value={id}>
                      <span className="inline-flex items-center gap-1.5">
                        <PlatformIcon platform={id} className="size-3.5" />
                        <span>
                          {PLATFORM_META[id].name} ({enabledSiteRules.filter((r) => r.platform === id).length})
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex items-center gap-2">
                <input
                  ref={importFileInputRef}
                  type="file"
                  accept={isIOS() ? undefined : '.tfrule,.txt'}
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) importFileMutation.mutate(file)
                  }}
                />
                <Button
                  variant="outline"
                  onClick={() => importFileInputRef.current?.click()}
                  disabled={!canAddRule || importFileMutation.isPending}
                >
                  {importFileMutation.isPending ? <LoaderIcon className="animate-spin" /> : <UploadIcon />}
                  Import
                </Button>
                <Button variant="outline" onClick={() => setAddOpen(true)} disabled={!canAddRule}>
                  <PlusIcon />
                  Add Rule
                </Button>
              </div>
            </div>
            {!canAddRule && (
              <p className="text-sm text-muted-foreground">
                Custom rule limit reached ({MAX_CUSTOM_RULES}). Delete an existing rule to add a new one.
              </p>
            )}
          </>
        )}
      </div>

      {showRemote ? (
        /* Remote search results */
        <div className="space-y-3">
          {!isSearching && debouncedQuery.length > 0 && remoteResults.length === 0 && (
            <div className="rounded-lg border border-dashed py-8 text-center space-y-2">
              <p className="text-sm text-muted-foreground">No shared rules found for "{debouncedQuery}".</p>
              <Button variant="outline" size="sm" onClick={() => setSearchQuery('')}>
                Clear search
              </Button>
            </div>
          )}
          {remoteResults.map((remote) => {
            const localRule = localByRemoteId.get(remote.id)
            const isPublished = localRule?.source?.type === 'published'
            const isSubscribed = localRule?.source?.type === 'subscribed'
            const isSubscribingThis = subscribeMutation.isPending && subscribeMutation.variables?.id === remote.id
            return (
              <div key={remote.id} className="rounded-lg border px-4 py-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div
                    role="button"
                    tabIndex={0}
                    className="flex-1 min-w-0 space-y-0.5 cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setPreviewRemote(remote)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setPreviewRemote(remote)
                      }
                    }}
                  >
                    <span className="text-sm font-medium block truncate hover:underline">{remote.name}</span>
                    {remote.description && (
                      <p className="text-xs text-muted-foreground line-clamp-2">{remote.description}</p>
                    )}
                  </div>
                  {isPublished ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled
                      className="shrink-0 h-7 text-xs"
                      aria-label={`${remote.name} published by you`}
                    >
                      <CloudIcon className="h-3.5 w-3.5 sm:mr-1" />
                      <span className="hidden sm:inline">Published</span>
                    </Button>
                  ) : isSubscribed ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleUnsubscribeRule(localRule!)}
                      disabled={deleteMutation.isPending}
                      aria-label={`Unsubscribe from ${remote.name}`}
                      className="shrink-0 h-7 text-xs"
                    >
                      <CheckIcon className="h-3.5 w-3.5 sm:mr-1" />
                      <span className="hidden sm:inline">Subscribed</span>
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => subscribeMutation.mutate(remote)}
                      disabled={subscribeMutation.isPending}
                      aria-label={`Subscribe to ${remote.name}`}
                      className="shrink-0 h-7 text-xs"
                    >
                      {isSubscribingThis ? (
                        <LoaderIcon className="h-3.5 w-3.5 animate-spin sm:mr-1" />
                      ) : (
                        <DownloadIcon className="h-3.5 w-3.5 sm:mr-1" />
                      )}
                      <span className="hidden sm:inline">Subscribe</span>
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-2 flex-wrap text-xs text-muted-foreground">
                  {(() => {
                    const remotePlatform = resolveRemotePlatform(remote.platform)
                    return (
                      isActivePlatform(remotePlatform) && (
                        <span
                          className="inline-flex items-center justify-center size-4 shrink-0"
                          title={PLATFORM_META[remotePlatform].name}
                          aria-label={PLATFORM_META[remotePlatform].name}
                        >
                          <PlatformIcon platform={remotePlatform} className="size-3.5" />
                        </span>
                      )
                    )
                  })()}
                  <Badge
                    variant={remote.action === 'block' ? 'destructive' : 'outline'}
                    className={`text-[10px] px-1.5 py-0 h-4 shrink-0 ${remote.action === 'hide' ? 'bg-amber-500 text-black border-transparent' : ''}`}
                  >
                    {formatActionLabel(remote.action)}
                  </Badge>
                  {remote.screenNameCount > 0 && (
                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 shrink-0">
                      <UsersIcon className="h-3 w-3 mr-1" />
                      {compactNumber(remote.screenNameCount)}
                    </Badge>
                  )}
                  <AuthorBadge
                    authorScreenName={remote.authorScreenName}
                    authorName={remote.authorName}
                    className="truncate"
                  />
                  <span className="tabular-nums">· {compactNumber(remote.subscriberCount)} subs</span>
                </div>
              </div>
            )
          })}
          {isFetchingNextSearchPage && (
            <div className="flex justify-center py-3">
              <LoaderIcon className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          )}
          <div ref={sentinelRef} className="h-1" />
        </div>
      ) : (
        /* Local rules */
        <div className="space-y-2.5">
          {[
            ...enabledSiteRules.filter((r) => platformFilter === 'all' || r.platform === platformFilter),
            ...(showDisabledSiteRules && platformFilter === 'all' ? disabledSiteRules : []),
          ].map((rule) => {
            const isPublishing = publishMutation.isPending && publishMutation.variables?.id === rule.id
            const isRowBusy = Boolean(pendingRuleActions[rule.id]) || isPublishing || syncingRuleId === rule.id
            return (
              <div
                key={rule.id}
                className={`rounded-lg border px-4 py-3 flex items-start justify-between gap-3 transition-opacity ${isRowBusy ? 'opacity-75' : ''}`}
              >
                {/* Left column: title, optional description, and metadata badges with consistent spacing */}
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div
                    role="button"
                    tabIndex={isRowBusy ? -1 : 0}
                    className={`space-y-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${isRowBusy ? 'pointer-events-none' : 'cursor-pointer'}`}
                    onClick={() => (rule.source?.type === 'subscribed' ? setViewRule(rule) : handleEditRule(rule))}
                    onKeyDown={(e) => {
                      if (isRowBusy) return
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        if (rule.source?.type === 'subscribed') setViewRule(rule)
                        else handleEditRule(rule)
                      }
                    }}
                  >
                    <span className="text-sm font-medium leading-5 block truncate hover:underline">{rule.name}</span>
                    {rule.description && (
                      <p className="text-xs text-muted-foreground line-clamp-2">{rule.description}</p>
                    )}
                  </div>

                  {/* Metadata badges */}
                  <div className="flex items-center gap-1.5 flex-wrap text-xs text-muted-foreground">
                    {isActivePlatform(rule.platform) && (
                      <span
                        className="inline-flex items-center justify-center size-5 shrink-0"
                        title={PLATFORM_META[rule.platform].name}
                        aria-label={PLATFORM_META[rule.platform].name}
                      >
                        <PlatformIcon platform={rule.platform} className="size-3.5" />
                      </span>
                    )}
                    {rule.source?.type === 'subscribed' && !isRowBusy ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Badge
                            variant={rule.action === 'block' ? 'destructive' : 'outline'}
                            className={`cursor-pointer gap-0.5 text-[10px] px-1.5 py-0 h-5 ${rule.action === 'hide' ? 'bg-amber-500 text-black border-transparent' : ''}`}
                          >
                            {formatActionLabel(rule.action)}
                            {rule.actionOverride && ' *'}
                            <ChevronDownIcon className="h-3 w-3 opacity-70" />
                          </Badge>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuRadioGroup
                            value={rule.action}
                            onValueChange={(v) =>
                              actionOverrideMutation.mutate({
                                id: rule.id,
                                actionOverride: v === rule.defaultAction ? undefined : (v as FilterAction),
                              })
                            }
                          >
                            {(['mark', 'hide', 'block'] as const).map((a) => {
                              const label = formatActionLabel(a)
                              return (
                                <DropdownMenuRadioItem key={a} value={a}>
                                  {label.charAt(0).toUpperCase() + label.slice(1)}
                                  {a === rule.defaultAction && ' (default)'}
                                </DropdownMenuRadioItem>
                              )
                            })}
                          </DropdownMenuRadioGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <Badge
                        variant={rule.action === 'block' ? 'destructive' : 'outline'}
                        className={`text-[10px] px-1.5 py-0 h-5 ${rule.action === 'hide' ? 'bg-amber-500 text-black border-transparent' : ''}`}
                      >
                        {formatActionLabel(rule.action)}
                        {rule.source?.type === 'subscribed' && rule.actionOverride && ' *'}
                      </Badge>
                    )}
                    {(rule.screenNameCount ?? 0) > 0 && (
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-5 shrink-0">
                        <UsersIcon className="h-3 w-3 mr-1" />
                        {compactNumber(rule.screenNameCount!)}
                      </Badge>
                    )}
                    {rule.source?.type === 'published' && (
                      <span title="Published to cloud" className="inline-flex items-center gap-1 text-muted-foreground">
                        <CloudIcon className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <AuthorBadge
                      authorScreenName={rule.source?.authorScreenName}
                      authorName={rule.source?.authorName}
                      className="truncate"
                    />
                  </div>
                </div>

                {/* Right column: toggle + menu aligned with title */}
                <div className="flex items-center gap-1 shrink-0 -mr-1.5 -mt-1">
                  <Switch
                    checked={rule.enabled}
                    disabled={isRowBusy}
                    aria-label={`Toggle ${rule.name}`}
                    onCheckedChange={(checked) => toggleMutation.mutate({ id: rule.id, enabled: checked })}
                  />
                  {isRowBusy ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      disabled
                      aria-label={pendingRuleActions[rule.id] ?? 'Working'}
                    >
                      <LoaderIcon className="h-4 w-4 animate-spin text-muted-foreground" />
                    </Button>
                  ) : (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground"
                          aria-label={`Actions for ${rule.name}`}
                        >
                          <MoreVerticalIcon className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {rule.source?.type === 'subscribed' ? (
                          <DropdownMenuItem onClick={() => setViewRule(rule)}>
                            <EyeIcon className="h-4 w-4" />
                            View Details
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onClick={() => handleEditRule(rule)}>
                            <PencilIcon className="h-4 w-4" />
                            Edit
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onClick={() => handleExportRule(rule)}>
                          <ShareIcon className="h-4 w-4" />
                          Export
                        </DropdownMenuItem>
                        {rule.source?.remoteId && (
                          <DropdownMenuItem onClick={() => handleCopyShareLink(rule.source!.remoteId!)}>
                            <LinkIcon className="h-4 w-4" />
                            Copy Link
                          </DropdownMenuItem>
                        )}
                        {user && (!rule.source || rule.source.type === 'local') && (
                          <DropdownMenuItem
                            onClick={() => handleRequestPublish(rule)}
                            disabled={publishMutation.isPending}
                          >
                            <CloudUploadIcon className="h-4 w-4" />
                            Publish
                          </DropdownMenuItem>
                        )}
                        {rule.source?.type === 'subscribed' && (
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={() => handleUnsubscribeRule(rule)}
                            disabled={deleteMutation.isPending}
                          >
                            <Link2OffIcon className="h-4 w-4" />
                            Unsubscribe
                          </DropdownMenuItem>
                        )}
                        {((user && rule.source?.type === 'published') ||
                          !rule.source ||
                          rule.source.type === 'local') && <DropdownMenuSeparator />}
                        {user && rule.source?.type === 'published' && (
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={async () => {
                              if (
                                await confirm({
                                  title: 'Unpublish Rule',
                                  description: `Are you sure you want to unpublish "${rule.name}"? It will be removed from the cloud and converted to a local rule.`,
                                  confirmText: 'Unpublish',
                                })
                              ) {
                                unpublishMutation.mutate(rule)
                              }
                            }}
                            disabled={unpublishMutation.isPending}
                          >
                            <CloudOffIcon className="h-4 w-4" />
                            Unpublish
                          </DropdownMenuItem>
                        )}
                        {(!rule.source || rule.source.type === 'local') && (
                          <DropdownMenuItem
                            variant="destructive"
                            onClick={async () => {
                              if (
                                await confirm({
                                  title: 'Delete Rule',
                                  description: `Are you sure you want to delete "${rule.name}"? This action cannot be undone.`,
                                  confirmText: 'Delete',
                                })
                              ) {
                                deleteMutation.mutate(rule.id)
                              }
                            }}
                          >
                            <TrashIcon className="h-4 w-4" />
                            Delete
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>
            )
          })}

          {platformFilter === 'all' && disabledSiteRules.length > 0 && (
            <button
              type="button"
              onClick={() => setShowDisabledSiteRules((prev) => !prev)}
              className="w-full rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/30 transition-colors"
            >
              {showDisabledSiteRules
                ? `Hide ${disabledSiteRules.length} rule${disabledSiteRules.length > 1 ? 's' : ''} from disabled sites`
                : `Show ${disabledSiteRules.length} hidden rule${disabledSiteRules.length > 1 ? 's' : ''} from disabled sites`}
            </button>
          )}

          {/* Recommended shared rules */}
          {filteredRecommendedRules.length > 0 && (
            <div className="space-y-2.5 pt-2">
              <span className="text-sm font-medium block">Recommended</span>
              {filteredRecommendedRules.map((remote) => {
                const remotePlatform = resolveRemotePlatform(remote.platform)
                return (
                  <div key={remote.id} className="rounded-lg border px-4 py-3 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div
                        role="button"
                        tabIndex={0}
                        className="flex-1 min-w-0 space-y-0.5 cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => setPreviewRemote(remote)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setPreviewRemote(remote)
                          }
                        }}
                      >
                        <span className="text-sm font-medium block truncate hover:underline">{remote.name}</span>
                        {remote.description && (
                          <p className="text-xs text-muted-foreground line-clamp-2">{remote.description}</p>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => subscribeMutation.mutate(remote)}
                        disabled={subscribeMutation.isPending}
                        aria-label={`Subscribe to ${remote.name}`}
                        className="shrink-0 h-7 text-xs"
                      >
                        <DownloadIcon className="h-3.5 w-3.5 sm:mr-1" />
                        <span className="hidden sm:inline">Subscribe</span>
                      </Button>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap text-xs text-muted-foreground">
                      {isActivePlatform(remotePlatform) && (
                        <span
                          className="inline-flex items-center justify-center size-5 shrink-0"
                          title={PLATFORM_META[remotePlatform].name}
                          aria-label={PLATFORM_META[remotePlatform].name}
                        >
                          <PlatformIcon platform={remotePlatform} className="size-3.5" />
                        </span>
                      )}
                      <Badge
                        variant={remote.action === 'block' ? 'destructive' : 'outline'}
                        className={`text-[10px] px-1.5 py-0 h-5 shrink-0 ${remote.action === 'hide' ? 'bg-amber-500 text-black border-transparent' : ''}`}
                      >
                        {formatActionLabel(remote.action)}
                      </Badge>
                      {remote.screenNameCount > 0 && (
                        <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-5 shrink-0">
                          <UsersIcon className="h-3 w-3 mr-1" />
                          {compactNumber(remote.screenNameCount)}
                        </Badge>
                      )}
                      <AuthorBadge
                        authorScreenName={remote.authorScreenName}
                        authorName={remote.authorName}
                        className="truncate"
                      />
                      <span className="tabular-nums">· {compactNumber(remote.subscriberCount)} subs</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      <RuleFormDialog
        mode="add"
        open={addOpen}
        onOpenChange={setAddOpen}
        defaultPlatform={platformFilter === 'all' ? (enabledPlatformList[0] ?? 'x') : platformFilter}
      />
      <RuleFormDialog
        mode="edit"
        open={!!editRule}
        onOpenChange={(open) => {
          if (!open) setEditRule(null)
        }}
        initialRule={editRule ?? undefined}
        initialAction={editRule?.action}
      />
      <LocalRuleDetailDialog
        open={!!viewRule}
        rule={viewRule ?? undefined}
        onOpenChange={(open) => {
          if (!open) setViewRule(null)
        }}
      />
      <RuleDetailDialog
        open={!!previewRemote}
        remote={previewRemote ?? undefined}
        localRule={previewRemote ? localByRemoteId.get(previewRemote.id) : undefined}
        onSubscribe={() => {
          if (previewRemote) subscribeMutation.mutate(previewRemote)
          setPreviewRemote(null)
        }}
        onUnsubscribe={() => {
          const existing = previewRemote ? localByRemoteId.get(previewRemote.id) : undefined
          if (existing) {
            setPreviewRemote(null)
            handleUnsubscribeRule(existing)
          }
        }}
        subscribing={subscribeMutation.isPending}
        onOpenChange={(open) => {
          if (!open) setPreviewRemote(null)
        }}
      />
      <ResponsiveDialog
        open={!!displayNameDialogRule}
        onOpenChange={(open) => {
          if (!open) setDisplayNameDialogRule(null)
        }}
      >
        <ResponsiveDialogContent className="sm:max-w-md">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Set a Public Display Name</ResponsiveDialogTitle>
          </ResponsiveDialogHeader>
          <p className="text-sm text-muted-foreground">
            Choose a public name to show as the author on your published rules. Your email address is never shown
            publicly, and you can change this anytime in Settings.
          </p>
          <form
            className="space-y-4 pt-2"
            onSubmit={async (e) => {
              e.preventDefault()
              const trimmed = displayNameInput.trim()
              if (!trimmed || !displayNameDialogRule) return
              try {
                await updateDisplayName.mutateAsync(trimmed)
                const target = displayNameDialogRule
                setDisplayNameDialogRule(null)
                publishMutation.mutate(target)
              } catch (err) {
                toast.error(err instanceof Error ? err.message : 'Failed to save display name')
              }
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="publish-display-name">Display name</Label>
              <Input
                id="publish-display-name"
                placeholder="e.g. alex_dev"
                value={displayNameInput}
                onChange={(e) => setDisplayNameInput(e.target.value)}
                maxLength={50}
                autoFocus
              />
            </div>
            <ResponsiveDialogFooter>
              <Button type="button" variant="outline" onClick={() => setDisplayNameDialogRule(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!displayNameInput.trim() || updateDisplayName.isPending}>
                {updateDisplayName.isPending ? 'Saving...' : 'Save & Publish'}
              </Button>
            </ResponsiveDialogFooter>
          </form>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </div>
  )
}

function RuleFormDialog({
  mode,
  open,
  onOpenChange,
  initialRule,
  initialAction,
  defaultPlatform = 'x',
}: {
  mode: 'add' | 'edit'
  open: boolean
  onOpenChange: (open: boolean) => void
  initialRule?: FilterRule
  initialAction?: FilterAction
  defaultPlatform?: ActivePlatformId
}) {
  const ruleRef = useRef(initialRule)
  const actionRef = useRef(initialAction)
  if (open) {
    ruleRef.current = initialRule
    actionRef.current = initialAction
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent
        onOpenAutoFocus={(e) => {
          if (mode === 'edit') e.preventDefault()
        }}
      >
        <RuleFormContent
          key={mode === 'edit' ? ruleRef.current?.id : `add-${defaultPlatform}`}
          mode={mode}
          initialRule={ruleRef.current}
          initialAction={actionRef.current}
          defaultPlatform={defaultPlatform}
          onOpenChange={onOpenChange}
        />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function RuleFormContent({
  mode,
  initialRule,
  initialAction,
  defaultPlatform = 'x',
  onOpenChange,
}: {
  mode: 'add' | 'edit'
  initialRule?: FilterRule
  initialAction?: FilterAction
  defaultPlatform?: ActivePlatformId
  onOpenChange: (open: boolean) => void
}) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const MAX_EDITABLE_SCREEN_NAMES = 200_000
  const initialScreenNameCount = initialRule?.screenNameCount ?? initialRule?.screenNames?.length ?? 0
  const isOversizedList = mode === 'edit' && initialScreenNameCount > MAX_EDITABLE_SCREEN_NAMES

  const [platform, setPlatform] = useState<ActivePlatformId>(() =>
    initialRule && isActivePlatform(initialRule.platform) ? initialRule.platform : defaultPlatform,
  )
  const platformMeta = PLATFORM_META[platform]
  const [name, setName] = useState(initialRule?.name ?? '')
  const [description, setDescription] = useState(initialRule?.description ?? '')
  const [condition, setCondition] = useState(() => formatExpr(initialRule?.condition ?? ''))
  const [screenNames, setScreenNames] = useState<string[]>(() => initialRule?.screenNames ?? [])
  const [loadingNames, setLoadingNames] = useState(
    () => mode === 'edit' && !isOversizedList && initialScreenNameCount > 0 && !initialRule?.screenNames,
  )
  const initialNamesRef = useRef<string[]>(initialRule?.screenNames ?? [])
  const [searchText, setSearchText] = useState('')
  const [action, setAction] = useState<FilterAction>(initialAction ?? 'mark')
  const [error, setError] = useState<string | null>(null)
  const [saveProgress, setSaveProgress] = useState<{ progress: number } | null>(null)
  const csvInputRef = useRef<HTMLInputElement>(null)
  const listParentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (mode !== 'edit' || !initialRule || isOversizedList || initialScreenNameCount === 0) return
    if (initialRule.screenNames) return
    let cancelled = false
    setLoadingNames(true)
    getRuleScreenNames(initialRule.id)
      .then((names) => {
        if (cancelled) return
        initialNamesRef.current = names
        setScreenNames(names)
      })
      .finally(() => {
        if (!cancelled) setLoadingNames(false)
      })
    return () => {
      cancelled = true
    }
  }, [mode, initialRule, isOversizedList, initialScreenNameCount])

  const screenNameSet = useMemo(() => new Set(screenNames), [screenNames])

  const normalizeScreenName = (s: string) => s.trim().replace(/^@/, '').toLowerCase()

  const filteredNames = useMemo(() => {
    if (!searchText.trim()) return screenNames
    const q = searchText.trim().replace(/^@/, '').toLowerCase()
    return screenNames.filter((n) => n.includes(q))
  }, [screenNames, searchText])

  const virtualizer = useVirtualizer({
    count: filteredNames.length,
    getScrollElement: () => listParentRef.current,
    estimateSize: () => 32,
    overscan: 20,
  })

  function addScreenNames(input: string) {
    const names = input
      .split(/[,\n\s]+/)
      .map(normalizeScreenName)
      .filter((n) => n && !screenNameSet.has(n))
    if (names.length === 0) return
    const total = screenNames.length + names.length
    if (initialRule?.source?.type === 'published' && total > api.MAX_SCREEN_NAMES_COUNT) {
      toast.error(
        `Rule can't have more than ${api.MAX_SCREEN_NAMES_COUNT.toLocaleString()} users (would be ${total.toLocaleString()}).`,
      )
      return
    }
    setScreenNames((prev) => {
      const set = new Set(prev)
      const added = names.filter((n) => !set.has(n))
      return [...added, ...prev]
    })
  }

  function removeScreenName(name: string) {
    setScreenNames((prev) => prev.filter((n) => n !== name))
  }

  function handleAddFromSearch() {
    if (!searchText.trim()) return
    addScreenNames(searchText)
    setSearchText('')
  }

  function handleSearchKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleAddFromSearch()
    }
  }

  const SCREEN_NAME_COLUMNS = ['screen_name', 'Screen Name', 'screenName'] as const

  const csvMutation = useMutation({
    mutationFn: (file: File) =>
      new Promise<string[]>((resolve, reject) => {
        let headerChecked = false
        const newNames: string[] = []
        Papa.parse(file, {
          header: true,
          skipEmptyLines: true,
          step(row) {
            const data = row.data as Record<string, string>
            if (!headerChecked) {
              headerChecked = true
              const hasColumn = SCREEN_NAME_COLUMNS.some((col) => col in data)
              if (!hasColumn) {
                reject(new Error(`Missing column: expected one of ${SCREEN_NAME_COLUMNS.join(', ')}`))
                return
              }
            }
            const sn = data['screen_name'] ?? data['Screen Name'] ?? data['screenName']
            if (sn?.trim()) {
              const normalized = normalizeScreenName(sn)
              if (normalized && !screenNameSet.has(normalized)) {
                newNames.push(normalized)
              }
            }
          },
          complete() {
            if (!headerChecked) {
              reject(new Error('CSV file is empty'))
            } else {
              resolve(newNames)
            }
          },
          error: (err) => reject(err),
        })
      }),
    onSuccess(newNames) {
      if (newNames.length === 0) {
        toast.warning('No new screen names found in CSV')
        return
      }
      const total = screenNames.length + newNames.length
      if (initialRule?.source?.type === 'published' && total > api.MAX_SCREEN_NAMES_COUNT) {
        const over = total - api.MAX_SCREEN_NAMES_COUNT
        toast.error(
          `CSV would push this rule to ${total.toLocaleString()} users ` +
            `(limit ${api.MAX_SCREEN_NAMES_COUNT.toLocaleString()}). ` +
            `Remove at least ${over.toLocaleString()} from the file or the current list and try again.`,
        )
        return
      }
      setScreenNames((prev) => {
        const set = new Set(prev)
        const added = newNames.filter((n) => !set.has(n))
        return [...added, ...prev]
      })
    },
    onError(err) {
      toast.error(err instanceof Error ? err.message : String(err))
    },
  })

  function handleCsvImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    csvMutation.mutate(file)
    e.target.value = ''
  }

  const saveMutation = useMutation({
    mutationFn: async (formattedCondition?: string) => {
      const trimmedCondition = (formattedCondition ?? condition.trim()) || undefined
      const names = screenNames.length > 0 ? screenNames : undefined
      const trimmedDescription = description.trim() || undefined
      if (mode === 'add') {
        const rule: CustomRule = {
          id: ulid(),
          platform,
          name: name.trim(),
          description: trimmedDescription,
          condition: trimmedCondition,
          action,
          screenNames: names,
          source: { type: 'local', authorScreenName: await getCurrentScreenName() },
        }
        const config: RuleConfig = { enabled: true }
        await addCustomRule(rule, config)
      } else if (initialRule!.source?.type === 'published' && initialRule!.source.remoteId) {
        // Server-first: remote is the source of truth for published rules.
        // Push to server before touching local IDB; on failure, abort so the user sees the error.
        const remoteId = initialRule!.source.remoteId
        await api.updateRule(remoteId, {
          name: name.trim(),
          description: trimmedDescription,
          condition: trimmedCondition,
          action,
        })
        const initialNames = initialNamesRef.current
        if (screenNamesDiffer(initialNames, screenNames)) {
          setSaveProgress({ progress: 0 })
          try {
            await api.updateRuleScreenNames(remoteId, screenNames, {
              onProgress: (p) => setSaveProgress({ progress: p }),
            })
          } finally {
            setSaveProgress(null)
          }
        }
        // Pull authoritative state back into IDB
        await syncSingleRule(remoteId)
      } else {
        const rule: CustomRule = {
          id: initialRule!.id,
          platform,
          name: name.trim(),
          description: trimmedDescription,
          condition: trimmedCondition,
          action,
          ...(isOversizedList ? { screenNameCount: initialRule!.screenNameCount } : { screenNames: screenNames }),
          source: initialRule!.source,
        }
        await updateCustomRule(rule)
      }
    },
    onSuccess: async () => {
      await notifyChange()
      queryClient.invalidateQueries({ queryKey: ['rules'] })
      onOpenChange(false)
    },
    onError: (err) => {
      setSaveProgress(null)
      if (err instanceof api.ApiError) {
        if (err.status === 401) {
          toast.error('Your session has expired. Please sign in again.')
          return
        }
        if (err.status === 403) {
          toast.error("You don't have permission to edit this rule.")
          return
        }
      }
      toast.error(err instanceof Error ? err.message : String(err))
    },
  })

  const hasScreenNames = screenNames.length > 0 || isOversizedList
  const hasCondition = condition.trim().length > 0

  async function handleSubmit() {
    if (!name.trim() || (!hasCondition && !hasScreenNames)) return

    let formattedCondition: string | undefined
    if (hasCondition) {
      const trimmed = condition.trim()
      const err = validate(trimmed)
      if (err) {
        setError(err)
        return
      }
      if (action === 'block' && conditionUsesSignalFields(trimmed)) {
        setError(
          'Rules using community location signals (user.based_in, user.likely_proxy, ' +
            'user.connected_region) can\'t use "block" — this data can be wrong or spoofed ' +
            '(e.g. via VPN). Use "hide" instead.',
        )
        return
      }
      if (conditionUsesSignalFields(trimmed)) {
        const acknowledged = await ensureSignalConsent(confirm)
        if (!acknowledged) return
      }
      // Canonical formatting happens at save time (not live-typing) so the
      // editor's native undo/redo keeps working after pasting.
      formattedCondition = formatExpr(trimmed)
      setCondition(formattedCondition)
    }

    saveMutation.mutate(formattedCondition)
  }

  function handleFormat() {
    const trimmed = condition.trim()
    if (!trimmed) {
      setError(null)
      return
    }
    const err = validate(trimmed)
    if (err) {
      setError(err)
      return
    }
    setError(null)
    setCondition(formatExpr(trimmed))
  }

  const canAdd =
    searchText.trim().length > 0 &&
    searchText.split(/[,\n\s]+/).some((s) => {
      const n = normalizeScreenName(s)
      return n.length > 0 && !screenNameSet.has(n)
    })

  return (
    <>
      <ResponsiveDialogHeader>
        <ResponsiveDialogTitle>{mode === 'add' ? 'Add Custom Rule' : 'Edit Rule'}</ResponsiveDialogTitle>
      </ResponsiveDialogHeader>
      <div className="space-y-4 w-full">
        <div>
          <Label>Platform</Label>
          <div className="mt-1.5">
            <Select
              value={platform}
              disabled={initialRule?.source?.type === 'published'}
              onValueChange={(v) => {
                const next = v as ActivePlatformId
                setPlatform(next)
                if (!PLATFORM_META[next].supportsBlock && action === 'block') {
                  setAction('hide')
                }
              }}
            >
              <SelectTrigger size="sm" aria-label="Platform" className="w-full sm:w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACTIVE_PLATFORMS.map((id) => (
                  <SelectItem key={id} value={id}>
                    <span className="inline-flex items-center gap-1.5">
                      <PlatformIcon platform={id} className="size-3.5" />
                      <span>{PLATFORM_META[id].name}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div>
          <Label>Name</Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="My filter rule"
            className="mt-1.5"
          />
        </div>
        <div>
          <Label>Description (optional)</Label>
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe what to filter, e.g. 'tweets about crypto from new accounts'"
            className="mt-1.5 min-h-[60px] max-h-[120px]"
          />
        </div>
        <div>
          <div className="flex items-center justify-between">
            <Label>Condition</Label>
            <Button variant="ghost" size="sm" onClick={handleFormat}>
              Format
            </Button>
          </div>
          <Textarea
            value={condition}
            onChange={(e) => {
              setCondition(e.target.value)
              setError(null)
            }}
            placeholder={platformMeta.exampleCondition}
            className="mt-1.5 font-mono min-h-[100px] max-h-[200px]"
          />
          {error && <p className="text-sm text-destructive mt-1">{error}</p>}
          <p className="text-xs text-muted-foreground mt-1.5">
            Fields: <span className="font-mono">{platformMeta.fieldsHint}</span>
            {' · '}
            <a
              href={`https://store.rxliuli.com/blog/rule-reference/#${platformMeta.docAnchor}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 underline hover:text-foreground"
            >
              Rule reference guide
              <ArrowUpRightIcon className="h-3 w-3" />
            </a>
          </p>
        </div>
        <div>
          <Label>Screen Names</Label>
          {isOversizedList ? (
            <div className="mt-1.5 rounded-md border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
              This rule contains <strong>{initialScreenNameCount.toLocaleString()}</strong> screen names stored in
              chunked storage. Inline editing is disabled for lists over {MAX_EDITABLE_SCREEN_NAMES.toLocaleString()}{' '}
              users — use <span className="font-mono">.tfrule</span> export/import to modify the list.
            </div>
          ) : loadingNames ? (
            <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground py-2">
              <LoaderIcon className="h-3.5 w-3.5 animate-spin" />
              Loading {initialScreenNameCount.toLocaleString()} screen names...
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2 mt-1.5">
                <Input
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder={`Search or add ${platformMeta.authorPrefix}username...`}
                  className="flex-1"
                />
                <Button variant="outline" size="sm" onClick={handleAddFromSearch} disabled={!canAdd}>
                  <PlusIcon className="h-4 w-4" />
                  Add
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => csvInputRef.current?.click()}
                  disabled={csvMutation.isPending}
                >
                  {csvMutation.isPending ? (
                    <LoaderIcon className="h-4 w-4 animate-spin" />
                  ) : (
                    <UploadIcon className="h-4 w-4" />
                  )}
                  CSV
                </Button>
                <input ref={csvInputRef} type="file" accept=".csv,.txt" className="hidden" onChange={handleCsvImport} />
              </div>
              {screenNames.length > 0 && (
                <div
                  ref={listParentRef}
                  className="mt-2 border rounded-md overflow-auto"
                  style={{ height: Math.min(filteredNames.length * 32, 192) }}
                >
                  <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
                    {virtualizer.getVirtualItems().map((virtualItem) => {
                      const sn = filteredNames[virtualItem.index]
                      if (sn === undefined) return null
                      return (
                        <div
                          key={sn}
                          className="absolute left-0 right-0 flex items-center justify-between px-3 text-sm font-mono hover:bg-muted/50"
                          style={{
                            height: virtualItem.size,
                            transform: `translateY(${virtualItem.start}px)`,
                          }}
                        >
                          <span className="truncate">@{sn}</span>
                          <button
                            type="button"
                            className="shrink-0 p-0.5 text-muted-foreground hover:text-destructive"
                            onClick={() => removeScreenName(sn)}
                          >
                            <XIcon className="h-3 w-3" />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
              <p className="text-xs text-muted-foreground mt-1.5">
                {screenNames.length > 0
                  ? `${screenNames.length.toLocaleString()} users${searchText.trim() && filteredNames.length !== screenNames.length ? ` (${filteredNames.length.toLocaleString()} shown)` : ''}`
                  : 'Add usernames manually or import from CSV (reads "screen_name" column).'}
              </p>
            </>
          )}
        </div>
      </div>
      <ResponsiveDialogFooter>
        <div className="w-full space-y-2">
          {saveProgress && (
            <div className="flex items-center gap-2">
              <Progress value={Math.round(saveProgress.progress * 100)} className="flex-1" />
              <span className="text-xs text-muted-foreground whitespace-nowrap">
                Uploading {Math.round(saveProgress.progress * 100)}%
              </span>
            </div>
          )}
          <div className="flex items-end justify-between gap-2">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs text-muted-foreground">Action</Label>
              <Select value={action} onValueChange={(v) => setAction(v as FilterAction)}>
                <SelectTrigger size="sm" aria-label="Action">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="mark">Collapse (one-line banner)</SelectItem>
                  <SelectItem value="hide">Hide</SelectItem>
                  {platformMeta.supportsBlock && <SelectItem value="block">Block</SelectItem>}
                </SelectContent>
              </Select>
            </div>
            <Button
              onClick={handleSubmit}
              disabled={!name.trim() || (!hasCondition && !hasScreenNames) || saveMutation.isPending}
            >
              {saveMutation.isPending ? <LoaderIcon className="h-4 w-4 animate-spin mr-1.5" /> : null}
              {mode === 'add' ? 'Add Rule' : 'Save'}
            </Button>
          </div>
        </div>
      </ResponsiveDialogFooter>
    </>
  )
}

function RuleDetailDialog({
  open,
  remote,
  localRule,
  onSubscribe,
  onUnsubscribe,
  subscribing,
  onOpenChange,
}: {
  open: boolean
  remote?: RemoteRule
  localRule?: FilterRule
  onSubscribe: () => void
  onUnsubscribe: () => void
  subscribing: boolean
  onOpenChange: (open: boolean) => void
}) {
  const remoteRef = useRef(remote)
  if (open && remote) remoteRef.current = remote
  const current = remoteRef.current

  const { data: detail, isLoading } = useQuery({
    queryKey: ['rule-detail', current?.id],
    queryFn: () => api.getRuleDetail(current!.id),
    enabled: !!current,
  })

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{current?.name}</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        {isLoading ? (
          <p className="text-sm text-muted-foreground py-4">Loading...</p>
        ) : detail ? (
          <div className="space-y-4 w-full">
            <div className="flex items-center gap-2 flex-wrap">
              {(() => {
                const detailPlatform = resolveRemotePlatform(detail.platform ?? current?.platform)
                return (
                  isActivePlatform(detailPlatform) && (
                    <Badge variant="secondary" className="gap-1">
                      <PlatformIcon platform={detailPlatform} className="size-3.5" />
                      {PLATFORM_META[detailPlatform].shortName}
                    </Badge>
                  )
                )
              })()}
              <AuthorBadge
                authorScreenName={current?.authorScreenName}
                authorName={current?.authorName}
                prefix="by "
                className="text-sm text-muted-foreground"
              />
              <Badge variant="secondary">{compactNumber(current?.subscriberCount ?? 0)} subs</Badge>
              {detail.action && (
                <Badge
                  variant={detail.action === 'block' ? 'destructive' : 'outline'}
                  className={detail.action === 'hide' ? 'bg-amber-500 text-black border-transparent' : undefined}
                >
                  {formatActionLabel(detail.action)}
                </Badge>
              )}
            </div>
            {detail.description && (
              <div>
                <Label>Description</Label>
                <p className="text-sm text-muted-foreground mt-1">{detail.description}</p>
              </div>
            )}
            {detail.condition && (
              <div>
                <Label>Condition</Label>
                <pre className="mt-1 p-3 rounded-md border bg-muted/50 text-sm font-mono whitespace-pre-wrap break-all max-h-[300px] overflow-auto">
                  {formatExpr(detail.condition)}
                </pre>
              </div>
            )}
            {detail.screenNames && detail.screenNames.length > 0 && (
              <div>
                <Label>Screen Names ({compactNumber(detail.screenNames.length)})</Label>
                <div className="mt-1 p-3 rounded-md border bg-muted/50 text-sm font-mono max-h-[160px] overflow-auto">
                  {detail.screenNames.slice(0, 100).map((sn) => (
                    <div key={sn}>@{sn}</div>
                  ))}
                  {detail.screenNames.length > 100 && (
                    <div className="text-muted-foreground mt-1">
                      ...and {(detail.screenNames.length - 100).toLocaleString()} more
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="text-sm text-destructive py-4">Failed to load rule details.</p>
        )}
        <ResponsiveDialogFooter>
          <Button
            variant="outline"
            onClick={async () => {
              await navigator.clipboard.writeText(`https://x.com/#tf-sub=${current?.id}`)
              toast.success('Share link copied')
            }}
          >
            <LinkIcon className="h-4 w-4 mr-1" />
            Copy Link
          </Button>
          {localRule?.source?.type === 'published' ? (
            <Button variant="secondary" disabled>
              <CloudIcon className="h-4 w-4 mr-1" />
              Published
            </Button>
          ) : localRule?.source?.type === 'subscribed' ? (
            <Button variant="secondary" onClick={onUnsubscribe}>
              <CheckIcon className="h-4 w-4 mr-1" />
              Subscribed
            </Button>
          ) : (
            <Button onClick={onSubscribe} disabled={subscribing || isLoading}>
              <DownloadIcon className="h-4 w-4 mr-1" />
              Subscribe
            </Button>
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function LocalRuleDetailDialog({
  open,
  rule,
  onOpenChange,
}: {
  open: boolean
  rule?: FilterRule
  onOpenChange: (open: boolean) => void
}) {
  const ruleRef = useRef(rule)
  if (open && rule) ruleRef.current = rule
  const current = ruleRef.current
  const screenNameCount = current?.screenNameCount ?? 0

  const { data: previewNames = [] } = useQuery({
    queryKey: ['rule-screen-names-preview', current?.id],
    queryFn: async () => {
      if (!current) return []
      const preview: string[] = []
      await forEachRuleScreenNameChunk(current.id, (chunk) => {
        if (preview.length >= 100) return
        preview.push(...chunk.slice(0, 100 - preview.length))
      })
      return preview
    },
    enabled: open && !!current && screenNameCount > 0,
  })

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{current?.name}</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        <div className="space-y-4 w-full">
          <div className="flex items-center gap-2 flex-wrap">
            <Badge variant="secondary">
              {!current?.source || current.source.type === 'local'
                ? 'Local'
                : current.source.type === 'subscribed'
                  ? 'Subscribed'
                  : 'Published'}
            </Badge>
            <AuthorBadge
              authorScreenName={current?.source?.authorScreenName}
              authorName={current?.source?.authorName}
              prefix="by "
              className="text-xs text-muted-foreground"
            />
            <Badge
              variant={current?.action === 'block' ? 'destructive' : 'outline'}
              className={current?.action === 'hide' ? 'bg-amber-500 text-black border-transparent' : undefined}
            >
              {formatActionLabel(current?.action)}
            </Badge>
          </div>
          {current?.description && (
            <div>
              <Label>Description</Label>
              <p className="text-sm text-muted-foreground mt-1">{current.description}</p>
            </div>
          )}
          {current?.condition && (
            <div>
              <Label>Condition</Label>
              <pre className="mt-1 p-3 rounded-md border bg-muted/50 text-sm font-mono whitespace-pre-wrap break-all max-h-[300px] overflow-auto">
                {formatExpr(current.condition)}
              </pre>
            </div>
          )}
          {screenNameCount > 0 && (
            <div>
              <Label>Screen Names ({compactNumber(screenNameCount)})</Label>
              <div className="mt-1 p-3 rounded-md border bg-muted/50 text-sm font-mono max-h-[160px] overflow-auto">
                {previewNames.map((sn) => (
                  <div key={sn}>@{sn}</div>
                ))}
                {screenNameCount > 100 && (
                  <div className="text-muted-foreground mt-1">
                    ...and {(screenNameCount - 100).toLocaleString()} more
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
