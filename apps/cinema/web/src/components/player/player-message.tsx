import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import { useCanGoBack, useRouter } from '@tanstack/react-router'
import { ArrowLeftIcon } from 'lucide-react'

// Returns to the page the viewer came from, or home when the player was opened directly.
export function useLeavePlayer() {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  return () => {
    if (canGoBack) {
      router.history.back()
    } else {
      void router.navigate({ to: '/' })
    }
  }
}

export function PlayerBackButton({ className }: { className?: string }) {
  const leave = useLeavePlayer()
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Back"
      className={cn('text-white hover:bg-white/10', className)}
      onClick={leave}
    >
      <ArrowLeftIcon className="size-6" />
    </Button>
  )
}

interface PlayerMessageProps {
  title: string
  description?: string
  onRetry?: () => void
}

// Full-screen explanation shown in place of the video when nothing can play.
export function PlayerMessage({
  title,
  description,
  onRetry,
}: PlayerMessageProps) {
  const leave = useLeavePlayer()
  return (
    <main className="flex min-h-svh items-center bg-black px-6 sm:px-12">
      <div className="flex max-w-xl flex-col items-start gap-5">
        <h1 className="text-headline text-balance">{title}</h1>
        {description ? (
          <p className="text-base text-pretty text-muted-foreground">
            {description}
          </p>
        ) : null}
        <div className="flex gap-3">
          {onRetry ? (
            <Button
              type="button"
              size="lg"
              className="h-10 px-4 text-sm"
              onClick={onRetry}
            >
              Retry
            </Button>
          ) : null}
          <Button
            type="button"
            size="lg"
            variant={onRetry ? 'outline' : 'default'}
            className="h-10 px-4 text-sm"
            onClick={leave}
          >
            Back
          </Button>
        </div>
      </div>
    </main>
  )
}
