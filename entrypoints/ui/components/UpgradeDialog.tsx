import { createContext, useCallback, useContext, useEffect, useId, useState } from 'react'
import { CheckIcon, CrownIcon, ExternalLinkIcon, Loader2Icon, LogInIcon } from 'lucide-react'
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/ui/responsive-dialog'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/entrypoints/ui/hooks/useAuth'
import { useSubscription } from '@/entrypoints/ui/hooks/useSubscription'
import { useLoginDialog } from '@/entrypoints/ui/components/LoginDialog'

/** App Store rules strictly forbid external payment links/checkout inside Safari extensions. */
const IS_SAFARI = import.meta.env.SAFARI
const PRICING_WEBSITE_URL = 'https://store.rxliuli.com/extensions/twitter-filter#pricing'

const PRO_MONTHLY_PLAN = {
  interval: 'monthly' as const,
  name: 'Pro Monthly',
  price: '$4.99',
  period: '/mo',
  subtitle: 'Billed monthly · Cancel anytime',
}

const PRO_FEATURES: readonly string[] = [
  'Ask AI assistant with live page preview (50 requests/day)',
  'Up to 10,000 AI-filtered posts/day (10× Free allowance)',
  'Up to 10 custom AI topics across all 8 platforms',
  'Up to 100 community rule subscriptions',
  'Everything in Free (unlimited local expression rules)',
] as const

interface UpgradeDialogContextValue {
  openUpgradeDialog: () => void
}

const UpgradeDialogContext = createContext<UpgradeDialogContextValue>({
  openUpgradeDialog: () => {},
})

export function useUpgradeDialog() {
  return useContext(UpgradeDialogContext)
}

function UpgradeDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const descriptionId = useId()
  const { user } = useAuth()
  const { openLoginDialog } = useLoginDialog()
  const { subscription, isPro, startCheckoutAsync, isStartingCheckout } = useSubscription()

  const [checkoutOpened, setCheckoutOpened] = useState(false)

  useEffect(() => {
    if (open) {
      setCheckoutOpened(false)
    }
  }, [open])

  // Auto-close once Pro becomes active after returning from Stripe checkout
  useEffect(() => {
    if (open && isPro) {
      onOpenChange(false)
    }
  }, [open, isPro, onOpenChange])

  const billingConfigured = subscription?.billingConfigured !== false

  const handleContinue = async () => {
    if (!user) {
      openLoginDialog()
      return
    }
    try {
      await startCheckoutAsync(PRO_MONTHLY_PLAN.interval)
      setCheckoutOpened(true)
    } catch {
      // Error toast is already handled by useSubscription
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-md" aria-describedby={descriptionId}>
        <ResponsiveDialogHeader className="space-y-1.5">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <CrownIcon className="h-4 w-4" aria-hidden="true" />
            </div>
            <ResponsiveDialogTitle className="text-base">Upgrade to Pro</ResponsiveDialogTitle>
          </div>
          <p id={descriptionId} className="text-xs text-muted-foreground">
            Unlock Ask AI and 10× daily AI filtering capacity. Activates automatically on your account.
          </p>
        </ResponsiveDialogHeader>

        <div className="space-y-4">
          <div className="rounded-lg border bg-card divide-y">
            <div className="flex items-baseline justify-between gap-3 px-4 py-3.5">
              <div className="space-y-0.5">
                <p className="text-sm font-semibold">{PRO_MONTHLY_PLAN.name}</p>
                <p className="text-[11px] text-muted-foreground">{PRO_MONTHLY_PLAN.subtitle}</p>
              </div>
              <div className="flex items-baseline gap-0.5 shrink-0">
                <span className="text-2xl font-bold tracking-tight tabular-nums">{PRO_MONTHLY_PLAN.price}</span>
                <span className="text-xs text-muted-foreground">{PRO_MONTHLY_PLAN.period}</span>
              </div>
            </div>

            <div className="px-4 py-3 space-y-2 bg-muted/20">
              <p className="text-xs font-medium">Included in Pro</p>
              <ul className="space-y-1.5 text-xs text-muted-foreground">
                {PRO_FEATURES.map((feature) => (
                  <li key={feature} className="flex items-start gap-2">
                    <CheckIcon className="h-3.5 w-3.5 mt-0.5 shrink-0 text-emerald-500" aria-hidden="true" />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="space-y-2">
            {user ? (
              <Button
                className="w-full"
                disabled={isStartingCheckout || !billingConfigured}
                onClick={() => void handleContinue()}
              >
                {isStartingCheckout ? (
                  <>
                    <Loader2Icon className="h-4 w-4 mr-1.5 animate-spin" aria-hidden="true" />
                    Opening checkout...
                  </>
                ) : (
                  <>
                    <CrownIcon className="h-4 w-4 mr-1.5" aria-hidden="true" />
                    Continue to Checkout — {PRO_MONTHLY_PLAN.price}
                    {PRO_MONTHLY_PLAN.period}
                  </>
                )}
              </Button>
            ) : (
              <Button className="w-full" onClick={() => openLoginDialog()}>
                <LogInIcon className="h-4 w-4 mr-1.5" aria-hidden="true" />
                Sign in to upgrade to Pro
              </Button>
            )}

            {checkoutOpened ? (
              <p className="text-[11px] text-center text-muted-foreground">
                Checkout opened in a new tab. Return here after subscribing — your Pro status syncs automatically.
              </p>
            ) : (
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground pt-0.5">
                <span className="truncate">
                  {user ? `Account: ${user.email}` : 'Sign in first so Pro links to your account.'}
                </span>
                <a
                  href={PRICING_WEBSITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 underline hover:text-foreground transition-colors"
                >
                  Full details
                  <ExternalLinkIcon className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}
          </div>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

export function UpgradeDialogProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)

  const openUpgradeDialog = useCallback(() => {
    if (IS_SAFARI) return
    setOpen(true)
  }, [])

  return (
    <UpgradeDialogContext.Provider value={{ openUpgradeDialog }}>
      {children}
      {!IS_SAFARI && <UpgradeDialog open={open} onOpenChange={setOpen} />}
    </UpgradeDialogContext.Provider>
  )
}
