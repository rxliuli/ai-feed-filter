import { useCallback, useEffect, useState } from 'react'
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ThemeProvider } from '@/integrations/theme/ThemeProvider'
import { ConfirmProvider } from '@/components/ui/alert-dialog'
import { Toaster } from '@/components/ui/sonner'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar'
import { RulesPage } from '@/entrypoints/ui/pages/RulesPage'
import { AiFilterPage } from '@/entrypoints/ui/pages/AiFilterPage'
import { AskAiPage } from '@/entrypoints/ui/pages/AskAiPage'
import { SitesPage } from '@/entrypoints/ui/pages/SitesPage'
import { StatsPage } from '@/entrypoints/ui/pages/StatsPage'
import { SettingsPage } from '@/entrypoints/ui/pages/SettingsPage'
import { LoginDialogProvider, useLoginDialog } from '@/entrypoints/ui/components/LoginDialog'
import { UpgradeDialogProvider } from '@/entrypoints/ui/components/UpgradeDialog'
import { MaskedEmail } from '@/entrypoints/ui/components/MaskedEmail'
import { useAuth } from '@/entrypoints/ui/hooks/useAuth'
import { useSubscription, useSubscriptionAutoSync } from '@/entrypoints/ui/hooks/useSubscription'
import { maskEmail } from '@/lib/auth/mask-email'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { onDataChanged, notifyChange } from '@/lib/storage'
import { getFilterEnabled, setFilterEnabled } from '@/lib/settings'
import { messager } from '@/lib/message'
import { migrateRuleStorage } from '@/lib/db'
import {
  consumePendingSidePanelTab,
  isSidePanelSurface,
  subscribePendingSidePanelTab,
} from '@/entrypoints/ui/utils/surface'
import {
  BarChart3Icon,
  ChevronsUpDownIcon,
  CrownIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FilterIcon,
  GlobeIcon,
  LogInIcon,
  LogOutIcon,
  SettingsIcon,
  SparklesIcon,
  Wand2Icon,
} from 'lucide-react'
import { SiDiscord } from 'react-icons/si'

const IS_SAFARI = import.meta.env.SAFARI
const DISCORD_INVITE_URL = 'https://discord.gg/gFhKUthc88'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 5000 },
  },
})

type TabId = 'stats' | 'sites' | 'rules' | 'ai' | 'ask-ai' | 'settings'

const VALID_TABS: readonly TabId[] = ['stats', 'sites', 'rules', 'ai', 'ask-ai', 'settings']

const NAV_ITEMS: Array<{
  id: TabId
  label: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { id: 'stats', label: 'Stats', icon: BarChart3Icon },
  { id: 'ai', label: 'AI Filter', icon: SparklesIcon },
  { id: 'ask-ai', label: 'Ask AI', icon: Wand2Icon },
  { id: 'rules', label: 'Rules', icon: FilterIcon },
  { id: 'sites', label: 'Sites', icon: GlobeIcon },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
]

function parseTabFromHash(): TabId | null {
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0]
  return VALID_TABS.includes(raw as TabId) ? (raw as TabId) : null
}

function getInitialTab(): TabId {
  const params = new URLSearchParams(window.location.search)
  if (params.has('subscribe')) return 'rules'
  return parseTabFromHash() ?? 'stats'
}

function useHashTab(): [TabId, (tab: TabId) => void] {
  const [tab, setTabState] = useState<TabId>(getInitialTab)

  // Ensure initial URL reflects the active tab hash
  useEffect(() => {
    if (!parseTabFromHash()) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/${tab}`)
    }
  }, [tab])

  useEffect(() => {
    const onHashChange = () => {
      const next = parseTabFromHash()
      if (next) setTabState(next)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  const setTab = useCallback((next: TabId) => {
    setTabState(next)
    const targetHash = `#/${next}`
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash
    }
  }, [])

  return [tab, setTab]
}

function AppSidebar({
  activeTab,
  onSelectTab,
  enabled,
  togglePending,
  onToggleEnabled,
}: {
  activeTab: TabId
  onSelectTab: (tab: TabId) => void
  enabled: boolean
  togglePending: boolean
  onToggleEnabled: (next: boolean) => void
}) {
  const { isMobile, setOpenMobile } = useSidebar()
  const { user, isLoading: authLoading, logout } = useAuth()
  const { isPro, isLoading: subLoading, subscription } = useSubscription()
  const { openLoginDialog } = useLoginDialog()
  const [showEmail, setShowEmail] = useState(false)

  useEffect(() => {
    setShowEmail(false)
  }, [user?.email])

  function handleNavClick(id: TabId) {
    onSelectTab(id)
    if (isMobile) setOpenMobile(false)
  }

  const avatarInitial = (user?.email?.[0] ?? '?').toUpperCase()

  return (
    <Sidebar>
      <SidebarHeader className="border-b px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <img src="/icon/48.png" alt="AI Feed Filter" className="h-6 w-6 rounded" />
          <span className="font-semibold text-sm tracking-tight">AI Feed Filter</span>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {NAV_ITEMS.filter((item) => !(IS_SAFARI && !isPro && item.id === 'ask-ai')).map((item) => {
                const Icon = item.icon
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      isActive={activeTab === item.id}
                      aria-current={activeTab === item.id ? 'page' : undefined}
                      className="h-10 md:h-8"
                      onClick={() => handleNavClick(item.id)}
                    >
                      <Icon className="h-4 w-4" />
                      <span className="flex-1">{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup className="mt-auto">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  asChild
                  className="group/discord h-10 md:h-8 text-muted-foreground hover:text-sidebar-accent-foreground"
                >
                  <a
                    href={DISCORD_INVITE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      if (isMobile) setOpenMobile(false)
                    }}
                  >
                    <SiDiscord
                      className="h-4 w-4 transition-colors group-hover/discord:text-indigo-500 dark:group-hover/discord:text-indigo-400"
                      aria-hidden="true"
                    />
                    <span className="flex-1 truncate">
                      Join Discord
                      <span className="sr-only"> (opens in new tab)</span>
                    </span>
                    <ExternalLinkIcon
                      className="size-3.5! opacity-50 transition-opacity group-hover/discord:opacity-100"
                      aria-hidden="true"
                    />
                  </a>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="border-t p-2 space-y-1.5">
        {authLoading && !user ? (
          <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5" aria-busy="true">
            <Skeleton className="h-7 w-7 rounded-full shrink-0" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-2.5 w-14" />
            </div>
          </div>
        ) : user ? (
          <DropdownMenu>
            <div className="w-full flex items-center gap-0.5 rounded-md hover:bg-sidebar-accent transition-colors">
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="min-w-0 flex-1 flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left"
                >
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary text-xs font-semibold">
                    {avatarInitial}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-medium truncate">{showEmail ? user.email : maskEmail(user.email)}</p>
                      {!subLoading && isPro && <CrownIcon className="h-3 w-3 text-amber-500 shrink-0" />}
                    </div>
                    {(!IS_SAFARI || isPro) && (
                      <p className="text-[11px] text-muted-foreground">
                        {subLoading ? 'Checking plan…' : isPro ? 'Pro plan' : 'Free plan'}
                      </p>
                    )}
                  </div>
                  <ChevronsUpDownIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                </button>
              </DropdownMenuTrigger>
              <button
                type="button"
                onClick={() => setShowEmail((prev) => !prev)}
                aria-label={showEmail ? 'Hide email' : 'Show email'}
                aria-pressed={showEmail}
                className="shrink-0 mr-1 p-1.5 rounded-md text-muted-foreground hover:text-foreground transition-colors"
              >
                {showEmail ? <EyeOffIcon className="h-3.5 w-3.5" /> : <EyeIcon className="h-3.5 w-3.5" />}
              </button>
            </div>
            <DropdownMenuContent side="top" align="start" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <MaskedEmail
                  email={user.email}
                  revealed={showEmail}
                  onToggle={() => setShowEmail((prev) => !prev)}
                  className="w-full justify-between"
                  textClassName="text-xs font-medium"
                />
                <p className="text-[11px] text-muted-foreground">
                  {isPro
                    ? `Pro · Up to ${(subscription?.entitlements.dailyAiLimit ?? 10000).toLocaleString()} AI posts/day`
                    : IS_SAFARI
                      ? 'Up to 1,000 AI posts/day'
                      : 'Free · Up to 1,000 AI posts/day'}
                </p>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => logout.mutate()} disabled={logout.isPending}>
                <LogOutIcon className="h-3.5 w-3.5 mr-2" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (isMobile) setOpenMobile(false)
              openLoginDialog()
            }}
            className="w-full flex items-center gap-2.5 rounded-md border border-dashed px-2.5 py-2 text-left hover:bg-sidebar-accent transition-colors"
          >
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <LogInIcon className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium">Sign in</p>
              <p className="text-[11px] text-muted-foreground truncate">
                {IS_SAFARI ? 'Up to 1,000 AI posts/day' : 'Up to 1,000 free AI posts/day'}
              </p>
            </div>
          </button>
        )}

        <div className="hidden md:flex flex-row items-center justify-between px-2 py-1.5">
          <span className="text-xs text-muted-foreground">{enabled ? 'Filtering on' : 'Paused'}</span>
          <Switch
            checked={enabled}
            onCheckedChange={onToggleEnabled}
            disabled={togglePending}
            aria-label="Enable filtering"
          />
        </div>
      </SidebarFooter>
    </Sidebar>
  )
}

function OptionsShell() {
  const qc = useQueryClient()
  const [activeTab, setActiveTab] = useHashTab()
  const [subscribeRemoteId, setSubscribeRemoteId] = useState<string | null>(null)
  useSubscriptionAutoSync()

  // Ensure extension-origin DB is initialized/migrated on first open
  useEffect(() => {
    migrateRuleStorage().catch(() => {})
  }, [])

  // Keep React Query cache in sync with background / x.com events
  useEffect(() => {
    return onDataChanged((type) => {
      if (type === 'rules') {
        qc.invalidateQueries({ queryKey: ['rules'] })
        qc.invalidateQueries({ queryKey: ['subscribed-ids'] })
        qc.invalidateQueries({ queryKey: ['legacy-migrated'] })
        qc.invalidateQueries({ queryKey: ['legacy-migration-summary'] })
      } else if (type === 'stats') {
        qc.invalidateQueries({ queryKey: ['stats'] })
        qc.invalidateQueries({ queryKey: ['daily-stats'] })
        qc.invalidateQueries({ queryKey: ['block-logs'] })
        qc.invalidateQueries({ queryKey: ['rules'] })
      } else if (type === 'settings') {
        qc.invalidateQueries({ queryKey: ['filter-enabled'] })
        qc.invalidateQueries({ queryKey: ['enabled-platforms'] })
      } else if (type === 'ai') {
        qc.invalidateQueries({ queryKey: ['ai-settings'] })
        qc.invalidateQueries({ queryKey: ['ai-usage'] })
      }
    })
  }, [qc])

  // Switch to Rules tab when opened via a share link while already open
  useEffect(() => {
    return messager.onMessage('openSubscribeInOptions', ({ data: remoteId }) => {
      setActiveTab('rules')
      setSubscribeRemoteId(remoteId)
    })
  }, [setActiveTab])

  const sidePanel = isSidePanelSurface()
  const [pendingTabResolved, setPendingTabResolved] = useState(!sidePanel)

  // Consume pending tab on mount & sync when Options or context menu targets Side Panel
  useEffect(() => {
    if (!sidePanel) return
    let active = true
    void consumePendingSidePanelTab()
      .then((pending) => {
        if (active && pending && VALID_TABS.includes(pending as TabId)) {
          setActiveTab(pending as TabId)
        }
      })
      .finally(() => {
        if (active) setPendingTabResolved(true)
      })
    const unsubscribe = subscribePendingSidePanelTab((next) => {
      if (VALID_TABS.includes(next as TabId)) {
        setActiveTab(next as TabId)
      }
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [sidePanel, setActiveTab])

  const { data: enabled = true } = useQuery({
    queryKey: ['filter-enabled'],
    queryFn: getFilterEnabled,
  })

  const toggleMutation = useMutation({
    mutationFn: async (next: boolean) => {
      await setFilterEnabled(next)
      await notifyChange('settings')
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['filter-enabled'] })
    },
  })

  const activeNav = NAV_ITEMS.find((item) => item.id === activeTab)!

  return (
    <SidebarProvider open={true}>
      <AppSidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        enabled={enabled}
        togglePending={toggleMutation.isPending}
        onToggleEnabled={(v) => toggleMutation.mutate(v)}
      />

      <SidebarInset className="min-w-0">
        {/* Mobile & Side Panel top header bar (fixed h-12 = 48px so sticky subheaders can offset with top-12) */}
        <header className="md:hidden sticky top-0 z-30 h-12 flex items-center justify-between border-b bg-background/95 backdrop-blur px-3">
          <div className="flex items-center gap-2">
            <SidebarTrigger />
            <span className="font-semibold text-sm tracking-tight">{activeNav.label}</span>
          </div>
          <div className="flex items-center gap-2 pr-1">
            <span className="text-xs text-muted-foreground">{enabled ? 'On' : 'Paused'}</span>
            <Switch
              checked={enabled}
              onCheckedChange={(v) => toggleMutation.mutate(v)}
              disabled={toggleMutation.isPending}
              aria-label="Enable filtering"
            />
          </div>
        </header>

        <div className="flex-1 min-w-0">
          {pendingTabResolved && (
            <div
              className={
                activeTab === 'ask-ai'
                  ? 'max-w-3xl mx-auto px-3 sm:px-8'
                  : 'max-w-3xl mx-auto px-3 sm:px-8 py-4 sm:py-6'
              }
            >
              {activeTab === 'stats' && <StatsPage />}
              {activeTab === 'sites' && <SitesPage />}
              {activeTab === 'rules' && (
                <RulesPage
                  subscribeRemoteId={subscribeRemoteId}
                  onConsumeSubscribeRemoteId={() => setSubscribeRemoteId(null)}
                />
              )}
              {activeTab === 'ai' && <AiFilterPage />}
              {activeTab === 'ask-ai' && <AskAiPage />}
              {activeTab === 'settings' && <SettingsPage />}
            </div>
          )}
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

export function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <ConfirmProvider>
          <LoginDialogProvider>
            <UpgradeDialogProvider>
              <OptionsShell />
              <Toaster richColors />
            </UpgradeDialogProvider>
          </LoginDialogProvider>
        </ConfirmProvider>
      </QueryClientProvider>
    </ThemeProvider>
  )
}
