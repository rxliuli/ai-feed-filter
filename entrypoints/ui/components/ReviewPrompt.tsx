import { useReviewPrompt } from '@extport/sdk/react'
import { StarIcon, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FEEDBACK_URL, reviewPrompt } from '@/lib/review'

export function ReviewPrompt() {
  const { visible, reviewUrl } = useReviewPrompt(reviewPrompt)

  if (!visible || !reviewUrl) {
    return null
  }

  return (
    <div
      role="region"
      aria-label="Review AI Feed Filter"
      className="bg-card text-card-foreground relative flex flex-col gap-3 rounded-lg border px-4 py-3 lg:flex-row lg:items-center lg:justify-between"
    >
      <div className="flex items-start gap-3 pr-8 lg:pr-0">
        <StarIcon className="mt-0.5 size-5 shrink-0 text-amber-500" />
        <div className="text-sm">
          <p className="font-medium">Enjoying AI Feed Filter?</p>
          <p className="text-muted-foreground">
            Built by an indie dev. If it keeps your feeds cleaner, a quick store review really helps!
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button size="sm" asChild>
          <a
            href={reviewUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => void reviewPrompt.markReviewed()}
          >
            Leave a Review
          </a>
        </Button>
        <Button variant="outline" size="sm" asChild>
          <a href={FEEDBACK_URL} target="_blank" rel="noopener noreferrer">
            Send Feedback
          </a>
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => void reviewPrompt.snooze()}
          aria-label="Close review prompt"
          title="Close"
          className="absolute top-2 right-2 lg:static"
        >
          <XIcon className="size-4" />
        </Button>
      </div>
    </div>
  )
}
