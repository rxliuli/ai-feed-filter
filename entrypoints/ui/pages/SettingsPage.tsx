import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuth } from '../hooks/useAuth'
import { useSubscription } from '../hooks/useSubscription'
import { useLoginDialog } from '../components/LoginDialog'
import { useUpgradeDialog } from '../components/UpgradeDialog'
import { MaskedEmail } from '../components/MaskedEmail'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { getLegacyMigrationSummary, isLegacyMigrated } from '@/lib/settings'
import { resetAllStats } from '@/lib/db'
import { getAiSettings, saveAiSettings } from '@/lib/ai/settings'
import { notifyChange } from '@/lib/storage'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/alert-dialog'
import { useTheme, type ThemeMode } from '@/integrations/theme/ThemeProvider'
import {
  CheckCircle2Icon,
  CheckIcon,
  CreditCardIcon,
  CrownIcon,
  InfoIcon,
  LogInIcon,
  LogOutIcon,
  MonitorIcon,
  PencilIcon,
  RefreshCwIcon,
  SunIcon,
  MoonIcon,
  RotateCcwIcon,
  ExternalLinkIcon,
  XIcon,
} from 'lucide-react'

/** App Store rules strictly forbid external payment links/checkout inside Safari extensions. */
const IS_SAFARI = import.meta.env.SAFARI

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { value: 'system', label: 'System', icon: MonitorIcon },
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
]

function AccountCard() {
  const { user, isLoading: authLoading, logout, updateDisplayName } = useAuth()
  const { openLoginDialog } = useLoginDialog()
  const { openUpgradeDialog } = useUpgradeDialog()
  const { subscription, isPro, isLoading, refresh, isRefreshing, openPortal, isOpeningPortal } = useSubscription()

  const [showEmail, setShowEmail] = useState(false)
  const [editingName, setEditingName] = useState(false)
  const [nameInput, setNameInput] = useState(user?.displayName ?? '')

  useEffect(() => {
    setNameInput(user?.displayName ?? '')
    setEditingName(false)
    setShowEmail(false)
  }, [user?.id, user?.displayName])

  const periodEndText = subscription?.currentPeriodEnd
    ? new Date(subscription.currentPeriodEnd).toLocaleDateString()
    : null

  if (authLoading && !user) {
    return (
      <div className="rounded-lg border px-4 py-4 space-y-2.5" aria-busy="true">
        <div className="flex items-center gap-3">
          <Skeleton className="h-9 w-9 rounded-full shrink-0" />
          <div className="space-y-1.5 flex-1">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-28" />
          </div>
        </div>
        <Skeleton className="h-3 w-56" />
      </div>
    )
  }

  if (!user) {
    return (
      <div className="rounded-lg border px-4 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Label>Account</Label>
            {!IS_SAFARI && (
              <Badge variant="secondary" className="text-[11px]">
                Free
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {IS_SAFARI
              ? 'Sign in to sync shared rules and track your daily AI usage.'
              : 'Sign in to sync shared rules, track your plan & AI usage, or upgrade to Pro.'}
          </p>
        </div>
        <Button size="sm" className="shrink-0 self-start sm:self-auto" onClick={() => openLoginDialog()}>
          <LogInIcon className="h-3.5 w-3.5 mr-1.5" />
          Sign in
        </Button>
      </div>
    )
  }

  const avatarInitial = (user.displayName?.[0] ?? user.email[0] ?? '?').toUpperCase()
  const trimmedName = nameInput.trim()

  return (
    <div className="rounded-lg border divide-y">
      {/* Identity Header + Inline Display Name */}
      <div className="px-4 py-3.5 flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary text-sm font-semibold">
            {avatarInitial}
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <MaskedEmail
                email={user.email}
                revealed={showEmail}
                onToggle={() => setShowEmail((v) => !v)}
                textClassName="text-sm font-medium"
              />
              {!isLoading && (!IS_SAFARI || isPro) && (
                <Badge variant={isPro ? 'default' : 'secondary'} className="text-[11px] h-5">
                  {isPro && <CrownIcon className="h-3 w-3 mr-1" />}
                  {isPro ? 'Pro' : 'Free'}
                </Badge>
              )}
              {subscription?.status === 'trialing' && (
                <Badge variant="outline" className="text-[11px] h-5">
                  Trial
                </Badge>
              )}
              {subscription?.status === 'past_due' && (
                <Badge variant="destructive" className="text-[11px] h-5">
                  Past due
                </Badge>
              )}
              {subscription?.cancelAtPeriodEnd && (
                <Badge variant="outline" className="text-[11px] h-5">
                  Cancels at period end
                </Badge>
              )}
            </div>

            {editingName ? (
              <form
                className="flex items-center gap-1.5 pt-0.5"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (!trimmedName) return
                  try {
                    await updateDisplayName.mutateAsync(trimmedName)
                    setEditingName(false)
                    toast.success('Display name updated')
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : 'Failed to update display name')
                  }
                }}
              >
                <Input
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="Public display name"
                  maxLength={50}
                  autoFocus
                  className="h-9 md:h-7 text-base md:text-xs max-w-[200px]"
                />
                <Button
                  type="submit"
                  size="icon"
                  variant="secondary"
                  className="h-7 w-7"
                  disabled={!trimmedName || updateDisplayName.isPending}
                  aria-label="Save display name"
                >
                  <CheckIcon className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7"
                  onClick={() => {
                    setNameInput(user.displayName ?? '')
                    setEditingName(false)
                  }}
                  aria-label="Cancel editing display name"
                >
                  <XIcon className="h-3.5 w-3.5" />
                </Button>
              </form>
            ) : (
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span>
                  Public name:{' '}
                  <span className={user.displayName ? 'text-foreground font-medium' : 'italic'}>
                    {user.displayName || 'Not set'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setEditingName(true)}
                  className="p-0.5 rounded text-muted-foreground hover:text-foreground transition-colors"
                  title="Edit public display name shown on published rules"
                  aria-label="Edit public display name"
                >
                  <PencilIcon className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0 text-muted-foreground"
          disabled={isRefreshing}
          title="Refresh plan status"
          aria-label="Refresh plan status"
          onClick={() => {
            void refresh()
              .then(() => toast.success('Plan status refreshed'))
              .catch(() => toast.error('Failed to refresh plan status'))
          }}
        >
          <RefreshCwIcon className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* Plan & Usage Summary + Actions */}
      <div className="px-4 py-3 space-y-3">
        <div className="space-y-0.5">
          <Label className="text-xs">{IS_SAFARI && !isPro ? 'Usage' : 'Plan & Usage'}</Label>
          {isLoading ? (
            <p className="text-xs text-muted-foreground">
              {IS_SAFARI && !isPro ? 'Loading usage details...' : 'Loading plan details...'}
            </p>
          ) : isPro ? (
            <p className="text-xs text-muted-foreground">
              Up to {subscription?.entitlements.dailyAiLimit.toLocaleString()} AI-filtered posts/day · Up to{' '}
              {subscription?.entitlements.maxCustomAiTopics} custom AI topics · Ask AI{' '}
              {subscription?.askAiUsage.remaining ?? subscription?.entitlements.dailyAskAiLimit}/
              {subscription?.entitlements.dailyAskAiLimit} left today
              {periodEndText ? ` · ${subscription?.cancelAtPeriodEnd ? 'Ends' : 'Renews'} ${periodEndText}` : ''}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Up to 1,000 AI-filtered posts/day · 1 custom AI topic · 10 subscribed rules
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {!IS_SAFARI &&
              (isLoading ? (
                <Skeleton className="h-7 w-28 rounded-md" />
              ) : isPro ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={isOpeningPortal || !subscription?.billingConfigured}
                  onClick={() => openPortal()}
                >
                  <CreditCardIcon className="h-3.5 w-3.5 mr-1.5" />
                  {isOpeningPortal ? 'Opening portal...' : 'Manage Subscription'}
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-7 text-xs"
                  disabled={subscription?.billingConfigured === false}
                  onClick={() => openUpgradeDialog()}
                >
                  <CrownIcon className="h-3.5 w-3.5 mr-1.5" />
                  Upgrade to Pro
                </Button>
              ))}
          </div>

          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs text-muted-foreground"
            disabled={logout.isPending}
            onClick={() => logout.mutate()}
          >
            <LogOutIcon className="h-3.5 w-3.5 mr-1.5" />
            Sign out
          </Button>
        </div>
      </div>
    </div>
  )
}

function AppearanceSection() {
  const { theme, setTheme } = useTheme()

  return (
    <div className="rounded-lg border px-4 py-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <Label>Appearance</Label>
          <p className="text-xs text-muted-foreground">Choose how the extension looks.</p>
        </div>
        <div className="inline-flex rounded-md border p-0.5 bg-muted/40 self-start sm:self-auto shrink-0">
          {THEME_OPTIONS.map((opt) => {
            const Icon = opt.icon
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setTheme(opt.value)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  theme === opt.value
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {opt.label}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function StorageAndDataSection() {
  const qc = useQueryClient()
  const confirm = useConfirm()

  const { data: migrated } = useQuery({
    queryKey: ['legacy-migrated'],
    queryFn: isLegacyMigrated,
  })
  const { data: summary } = useQuery({
    queryKey: ['legacy-migration-summary'],
    queryFn: getLegacyMigrationSummary,
  })

  const resetStatsMutation = useMutation({
    mutationFn: async () => {
      await resetAllStats()
      const ai = await getAiSettings()
      await saveAiSettings({
        ...ai,
        topics: ai.topics.map((t) => ({ ...t, matched: 0 })),
      })
      await notifyChange('stats')
      await notifyChange('ai')
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['stats'] })
      qc.invalidateQueries({ queryKey: ['daily-stats'] })
      qc.invalidateQueries({ queryKey: ['platform-stats'] })
      qc.invalidateQueries({ queryKey: ['rules'] })
      qc.invalidateQueries({ queryKey: ['ai-settings'] })
      toast.success('Statistics reset')
    },
  })

  return (
    <div className="rounded-lg border divide-y">
      {migrated !== undefined && (
        <div className="px-4 py-3">
          <div className="flex items-start gap-2.5">
            {migrated ? (
              <CheckCircle2Icon className="h-4 w-4 text-emerald-500 mt-0.5 shrink-0" />
            ) : (
              <InfoIcon className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
            )}
            <div className="space-y-0.5">
              <Label>Extension Storage</Label>
              {migrated ? (
                <p className="text-xs text-muted-foreground">
                  {summary?.hadLegacyDb
                    ? `Migrated ${summary.rulesCount} rule(s), ${summary.blockLogsCount} block log(s), and ${summary.signalCacheCount} cached signal(s) from x.com storage.`
                    : 'Data is stored safely in extension storage.'}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  If you have rules from an earlier version, open or refresh{' '}
                  <a href="https://x.com" target="_blank" rel="noopener noreferrer" className="underline">
                    x.com
                  </a>{' '}
                  to automatically import them.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="space-y-0.5">
          <Label>Reset Statistics</Label>
          <p className="text-xs text-muted-foreground">
            Clear scanned/filtered counters, daily history, and per-topic match counts. Rules are not affected.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={resetStatsMutation.isPending}
          onClick={async () => {
            if (
              await confirm({
                title: 'Reset Statistics',
                description:
                  'This clears all scanned/filtered totals, daily charts, and per-rule/AI match counters. Your rules and topics will remain untouched.',
                confirmText: 'Reset',
              })
            ) {
              resetStatsMutation.mutate()
            }
          }}
        >
          <RotateCcwIcon className="h-3.5 w-3.5 mr-1.5" />
          Reset
        </Button>
      </div>
    </div>
  )
}

function AboutSection() {
  const version = browser.runtime.getManifest().version

  return (
    <div className="rounded-lg border px-4 py-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="space-y-0.5">
          <Label>About AI Feed Filter</Label>
          <p className="text-xs text-muted-foreground">Version {version} · Local-first feed filtering</p>
          <p className="text-xs text-muted-foreground">
            AI Filter inspired by{' '}
            <a
              href="https://goodvibes.tools/"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-foreground transition-colors"
            >
              GoodVibes
            </a>
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <a
            href="https://github.com/rxliuli/ai-feed-filter"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
          >
            GitHub
            <ExternalLinkIcon className="h-3 w-3" />
          </a>
          <a
            href="https://store.rxliuli.com/extensions/twitter-filter"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
          >
            Website
            <ExternalLinkIcon className="h-3 w-3" />
          </a>
          <a
            href="https://store.rxliuli.com/support"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
          >
            Support
            <ExternalLinkIcon className="h-3 w-3" />
          </a>
        </div>
      </div>
    </div>
  )
}

export function SettingsPage() {
  return (
    <div className="space-y-4">
      <h2 className="text-base font-semibold">Settings</h2>
      <AccountCard />
      <AppearanceSection />
      <StorageAndDataSection />
      <AboutSection />
    </div>
  )
}
