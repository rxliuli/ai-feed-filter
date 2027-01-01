import * as React from 'react'
import { createContext, useCallback, useContext, useRef, useState } from 'react'
import { AlertDialog as AlertDialogPrimitive } from 'radix-ui'
import { LoaderIcon } from 'lucide-react'

import { cn } from '@/lib/utils'
import { buttonVariants } from '@/components/ui/button'

// ============= Primitive components =============

function AlertDialogOverlay({ className, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  return (
    <AlertDialogPrimitive.Overlay
      data-slot="alert-dialog-overlay"
      className={cn(
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50',
        className,
      )}
      {...props}
    />
  )
}

function AlertDialogContent({
  className,
  container,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content> & {
  container?: HTMLElement
}) {
  return (
    <AlertDialogPrimitive.Portal container={container}>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        className={cn(
          'bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 outline-none sm:max-w-lg',
          className,
        )}
        onWheel={(e) => e.stopPropagation()}
        onTouchMove={(e) => e.stopPropagation()}
        {...props}
      />
    </AlertDialogPrimitive.Portal>
  )
}

// ============= Imperative confirm API =============

interface ConfirmOptions {
  title: string
  description: string
  confirmText?: string
  /** Optional async action executed while the confirm button displays a spinner; dialog closes only after it finishes */
  onConfirm?: () => Promise<void> | void
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>

const ConfirmContext = createContext<ConfirmFn | null>(null)

export function useConfirm(): ConfirmFn {
  const fn = useContext(ConfirmContext)
  if (!fn) throw new Error('useConfirm must be used within <ConfirmProvider>')
  return fn
}

export function ConfirmProvider({ container, children }: { container?: HTMLElement; children: React.ReactNode }) {
  const [state, setState] = useState<{ options: ConfirmOptions; open: boolean } | null>(null)
  const [pending, setPending] = useState(false)
  const resolveRef = useRef<((value: boolean) => void) | null>(null)

  const confirm = useCallback<ConfirmFn>((options) => {
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve
      setPending(false)
      setState({ options, open: true })
    })
  }, [])

  const handleResult = useCallback((result: boolean) => {
    resolveRef.current?.(result)
    resolveRef.current = null
    setPending(false)
    setState(null)
  }, [])

  const handleConfirmClick = useCallback(
    async (e: React.MouseEvent) => {
      const onConfirm = state?.options.onConfirm
      if (!onConfirm) {
        handleResult(true)
        return
      }
      e.preventDefault()
      if (pending) return
      setPending(true)
      try {
        await onConfirm()
        handleResult(true)
      } catch {
        handleResult(false)
      }
    },
    [state, pending, handleResult],
  )

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialogPrimitive.Root
        open={state?.open ?? false}
        onOpenChange={(open) => {
          if (!open && !pending) handleResult(false)
        }}
      >
        <AlertDialogContent container={container}>
          <div className="flex flex-col gap-2 text-center sm:text-left">
            <AlertDialogPrimitive.Title className="text-lg leading-none font-semibold">
              {state?.options.title}
            </AlertDialogPrimitive.Title>
            <AlertDialogPrimitive.Description className="text-muted-foreground text-sm">
              {state?.options.description}
            </AlertDialogPrimitive.Description>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogPrimitive.Cancel
              className={buttonVariants({ variant: 'outline' })}
              disabled={pending}
              onClick={() => handleResult(false)}
            >
              Cancel
            </AlertDialogPrimitive.Cancel>
            <AlertDialogPrimitive.Action
              className={buttonVariants({ variant: 'destructive' })}
              disabled={pending}
              onClick={handleConfirmClick}
            >
              {pending && <LoaderIcon className="h-4 w-4 animate-spin mr-1.5" />}
              {state?.options.confirmText ?? 'Confirm'}
            </AlertDialogPrimitive.Action>
          </div>
        </AlertDialogContent>
      </AlertDialogPrimitive.Root>
    </ConfirmContext.Provider>
  )
}
