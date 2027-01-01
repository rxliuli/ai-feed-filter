import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { ArrowLeftIcon, MailIcon, SparklesIcon, UserIcon } from 'lucide-react'
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/ui/responsive-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/entrypoints/ui/hooks/useAuth'

export interface OpenLoginDialogOptions {
  onSuccess?: () => void
}

interface LoginDialogContextValue {
  openLoginDialog: (options?: OpenLoginDialogOptions) => void
}

const LoginDialogContext = createContext<LoginDialogContextValue>({
  openLoginDialog: () => {},
})

export function useLoginDialog() {
  return useContext(LoginDialogContext)
}

const RESEND_COOLDOWN_SECONDS = 60

function defaultDisplayNameFromEmail(email: string): string {
  const at = email.indexOf('@')
  const raw = at > 0 ? email.slice(0, at) : email
  return raw.trim().slice(0, 50)
}

function LoginDialog({
  open,
  onOpenChange,
  onLoginSuccess,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onLoginSuccess: () => void
}) {
  const { sendCode, login, updateDisplayName } = useAuth()
  const [step, setStep] = useState<'email' | 'code' | 'displayName'>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const lastSubmittedCodeRef = useRef<string | null>(null)

  // Reset transient state when dialog closes
  useEffect(() => {
    if (!open) {
      setStep('email')
      setCode('')
      setDisplayName('')
      setCooldown(0)
      lastSubmittedCodeRef.current = null
      sendCode.reset()
      login.reset()
      updateDisplayName.reset()
    }
  }, [open])

  // Resend cooldown ticker
  useEffect(() => {
    if (cooldown <= 0) return
    const timer = setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000)
    return () => clearTimeout(timer)
  }, [cooldown])

  const submitEmail = () => {
    const trimmed = email.trim()
    if (!trimmed || sendCode.isPending) return
    sendCode.mutate(trimmed, {
      onSuccess: () => {
        setStep('code')
        setCode('')
        lastSubmittedCodeRef.current = null
        setCooldown(RESEND_COOLDOWN_SECONDS)
      },
    })
  }

  const submitCode = useCallback(
    (value: string) => {
      const trimmedEmail = email.trim()
      if (value.length !== 6 || !trimmedEmail || login.isPending) return
      if (lastSubmittedCodeRef.current === value) return
      lastSubmittedCodeRef.current = value
      login.mutate(
        { email: trimmedEmail, code: value },
        {
          onSuccess: (signedInUser) => {
            if (signedInUser?.displayName?.trim()) {
              onOpenChange(false)
              onLoginSuccess()
            } else {
              setDisplayName(defaultDisplayNameFromEmail(signedInUser?.email || trimmedEmail))
              setStep('displayName')
            }
          },
          onError: () => {
            lastSubmittedCodeRef.current = null
          },
        },
      )
    },
    [email, login, onLoginSuccess, onOpenChange],
  )

  const submitDisplayName = () => {
    const trimmed = displayName.trim()
    if (!trimmed || updateDisplayName.isPending) return
    updateDisplayName.mutate(trimmed, {
      onSuccess: () => {
        onOpenChange(false)
        onLoginSuccess()
      },
    })
  }

  const handleCodeChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 6)
    setCode(digits)
    if (digits.length === 6) {
      submitCode(digits)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent className="sm:max-w-sm">
        <ResponsiveDialogHeader className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              {step === 'email' ? (
                <SparklesIcon className="h-4 w-4" />
              ) : step === 'code' ? (
                <MailIcon className="h-4 w-4" />
              ) : (
                <UserIcon className="h-4 w-4" />
              )}
            </div>
            <ResponsiveDialogTitle className="text-base">
              {step === 'email'
                ? 'Sign in to AI Feed Filter'
                : step === 'code'
                  ? 'Check your inbox'
                  : 'Choose a display name'}
            </ResponsiveDialogTitle>
          </div>
          <p className="text-xs text-muted-foreground">
            {step === 'email'
              ? import.meta.env.SAFARI
                ? 'Sync shared rules across devices and unlock up to 1,000 AI-filtered posts per day.'
                : 'Sync shared rules across devices and unlock up to 1,000 free AI-filtered posts per day.'
              : step === 'code'
                ? `Enter the 6-digit verification code sent to ${email.trim()}.`
                : 'Shown publicly on shared rules you publish. Your email address is never shown publicly.'}
          </p>
        </ResponsiveDialogHeader>

        {step === 'email' ? (
          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="login-email" className="text-xs">
                Email address
              </Label>
              <Input
                id="login-email"
                type="email"
                autoFocus
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitEmail()
                }}
              />
            </div>

            {sendCode.isError && (
              <p className="text-xs text-destructive">{sendCode.error?.message || 'Failed to send code'}</p>
            )}

            <Button className="w-full" onClick={submitEmail} disabled={!email.trim() || sendCode.isPending}>
              {sendCode.isPending ? 'Sending code...' : 'Continue with Email'}
            </Button>

            <p className="text-[11px] text-center text-muted-foreground">
              We&apos;ll email you a one-time code — no password required.
            </p>
          </div>
        ) : step === 'code' ? (
          <div className="space-y-3.5 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="login-otp" className="text-xs">
                6-digit code
              </Label>
              <Input
                id="login-otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => handleCodeChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitCode(code)
                }}
                className="text-center font-mono text-lg tracking-[0.45em] h-11"
              />
            </div>

            {login.isError && (
              <p className="text-xs text-destructive text-center">
                {login.error?.message || 'Invalid or expired code'}
              </p>
            )}

            <Button className="w-full" onClick={() => submitCode(code)} disabled={code.length !== 6 || login.isPending}>
              {login.isPending ? 'Verifying...' : 'Verify & Sign in'}
            </Button>

            <div className="flex items-center justify-between text-xs pt-0.5">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setStep('email')
                  setCode('')
                  login.reset()
                }}
              >
                <ArrowLeftIcon className="h-3 w-3" />
                Change email
              </button>

              <button
                type="button"
                disabled={cooldown > 0 || sendCode.isPending}
                className="text-muted-foreground hover:text-foreground disabled:opacity-50 disabled:pointer-events-none"
                onClick={submitEmail}
              >
                {cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="login-display-name" className="text-xs">
                Public display name
              </Label>
              <Input
                id="login-display-name"
                type="text"
                autoFocus
                maxLength={50}
                placeholder="e.g. alex_dev"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return
                  if (e.key === 'Enter') submitDisplayName()
                }}
              />
            </div>

            {updateDisplayName.isError && (
              <p className="text-xs text-destructive">
                {updateDisplayName.error?.message || 'Failed to save display name'}
              </p>
            )}

            <Button
              className="w-full"
              onClick={submitDisplayName}
              disabled={!displayName.trim() || updateDisplayName.isPending}
            >
              {updateDisplayName.isPending ? 'Saving...' : 'Continue'}
            </Button>

            <p className="text-[11px] text-center text-muted-foreground">You can change this anytime in Settings.</p>
          </div>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

export function LoginDialogProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const pendingSuccessRef = useRef<(() => void) | null>(null)

  const openLoginDialog = useCallback((options?: OpenLoginDialogOptions) => {
    pendingSuccessRef.current = options?.onSuccess ?? null
    setOpen(true)
  }, [])

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen) {
      pendingSuccessRef.current = null
    }
  }, [])

  const handleLoginSuccess = useCallback(() => {
    const cb = pendingSuccessRef.current
    pendingSuccessRef.current = null
    cb?.()
  }, [])

  return (
    <LoginDialogContext.Provider value={{ openLoginDialog }}>
      {children}
      <LoginDialog open={open} onOpenChange={handleOpenChange} onLoginSuccess={handleLoginSuccess} />
    </LoginDialogContext.Provider>
  )
}
