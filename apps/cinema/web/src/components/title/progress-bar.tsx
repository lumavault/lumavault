import type { WatchProgress } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { cn } from '@lumavault/ui/lib/utils'
import { progressFraction } from '#/lib/progress'

interface ProgressBarProps {
  progress: WatchProgress | undefined
  className?: string
}

export function ProgressBar({ progress, className }: ProgressBarProps) {
  const fraction = progressFraction(progress)
  if (fraction <= 0) {
    return null
  }
  const percent = Math.round(fraction * 100)

  return (
    <div
      role="progressbar"
      aria-label={`${percent}% watched`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className={cn('h-1 w-full overflow-hidden bg-foreground/20', className)}
    >
      <div
        className="h-full bg-primary"
        style={{ width: `${fraction * 100}%` }}
      />
    </div>
  )
}
