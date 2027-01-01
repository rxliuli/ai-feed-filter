import { useState } from 'react'
import { EyeIcon, EyeOffIcon } from 'lucide-react'
import { maskEmail } from '@/lib/auth/mask-email'
import { cn } from '@/lib/utils'

export interface MaskedEmailProps {
  email: string
  /** Optional controlled reveal state. When omitted, uses ephemeral local React state. */
  revealed?: boolean
  onToggle?: () => void
  className?: string
  textClassName?: string
  buttonClassName?: string
}

export function MaskedEmail({
  email,
  revealed: controlledRevealed,
  onToggle,
  className,
  textClassName,
  buttonClassName,
}: MaskedEmailProps) {
  const [uncontrolledRevealed, setUncontrolledRevealed] = useState(false)
  const isControlled = controlledRevealed !== undefined
  const revealed = isControlled ? controlledRevealed : uncontrolledRevealed

  const handleToggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    if (isControlled) {
      onToggle?.()
    } else {
      setUncontrolledRevealed((prev) => !prev)
    }
  }

  return (
    <span className={cn('inline-flex items-center gap-1.5 min-w-0 max-w-full', className)}>
      <span className={cn('truncate', textClassName)}>{revealed ? email : maskEmail(email)}</span>
      <button
        type="button"
        onClick={handleToggle}
        aria-label={revealed ? 'Hide email' : 'Show email'}
        aria-pressed={revealed}
        className={cn(
          'shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground transition-colors',
          buttonClassName,
        )}
      >
        {revealed ? <EyeOffIcon className="h-3.5 w-3.5" /> : <EyeIcon className="h-3.5 w-3.5" />}
      </button>
    </span>
  )
}
