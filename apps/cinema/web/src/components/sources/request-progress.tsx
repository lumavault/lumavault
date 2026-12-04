import {
  RequestMode,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { cn } from '@lumavault/ui/lib/utils'
import { isActiveStep, stepLabel } from '#/components/sources/my-requests'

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

// Reads like "Wait for quality · Downloading 42%", in neutral words only.
export function progressText({ mode, step, percent }: JobProgress): string {
  // Ready and Unavailable are left out, since the request status already says them.
  const stepText =
    step !== ViewerStep.UNSPECIFIED && isActiveStep(step)
      ? stepLabel(step, percent)
      : ''
  return [MODE_TEXT[mode], stepText].filter(Boolean).join(' · ')
}

export function RequestProgress({
  progress,
  className,
}: {
  progress: JobProgress
  className?: string
}) {
  const text = progressText(progress)
  if (!text) {
    return null
  }
  return (
    <span
      data-testid="request-progress"
      className={cn('text-sm font-medium text-muted-foreground', className)}
    >
      {text}
    </span>
  )
}
