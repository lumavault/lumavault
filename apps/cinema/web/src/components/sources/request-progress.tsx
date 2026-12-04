import {
  RequestMode,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { cn } from '@lumavault/ui/lib/utils'
import {
  isActiveStep,
  overallProgress,
  stepLabel,
} from '#/components/sources/my-requests'

// What is running for a title, from the request status or the relay playback reply.
export interface JobProgress {
  mode: RequestMode
  step: ViewerStep
  percent?: number
}

export const MODE_TEXT: Record<RequestMode, string> = {
  [RequestMode.UNSPECIFIED]: '',
  [RequestMode.WHEN_READY]: 'When ready',
  [RequestMode.ASAP]: 'Play now',
  [RequestMode.WAIT_FOR_QUALITY]: 'Wait for quality',
}

// Reads like "Downloading to library" or "Downloading to library · Connecting", without numbers.
export function progressText(progress?: JobProgress): string {
  const step = progress?.step ?? ViewerStep.UNSPECIFIED
  if (
    step !== ViewerStep.UNSPECIFIED &&
    step !== ViewerStep.DOWNLOADING &&
    isActiveStep(step)
  ) {
    return `Downloading to library · ${stepLabel(step)}`
  }
  return 'Downloading to library'
}

export function RequestProgress({
  progress,
  className,
}: {
  progress?: JobProgress
  className?: string
}) {
  const step = progress?.step ?? ViewerStep.UNSPECIFIED
  const text = progressText(progress)
  return (
    <span
      data-testid="request-progress"
      className={cn(
        'inline-flex flex-col gap-1 text-sm font-medium text-muted-foreground',
        className,
      )}
    >
      <span>{text}</span>
      <Progress
        value={overallProgress(step, progress?.percent)}
        aria-label="Downloading to library"
        className="w-28 sm:w-32"
      />
    </span>
  )
}
