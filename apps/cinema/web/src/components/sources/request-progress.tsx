import {
  RequestMode,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { cn } from '@lumavault/ui/lib/utils'

// What is running for a title, from the request status or the relay playback reply.
export interface JobProgress {
  mode: RequestMode
  step: ViewerStep
  percent?: number
}

const MODE_TEXT: Record<RequestMode, string> = {
  [RequestMode.UNSPECIFIED]: '',
  [RequestMode.WHEN_READY]: 'When ready',
  [RequestMode.ASAP]: 'Play now',
  [RequestMode.WAIT_FOR_QUALITY]: 'Wait for quality',
}

// Ready and Unavailable are left out, since the request status already says them.
const STEP_TEXT: Record<ViewerStep, string> = {
  [ViewerStep.UNSPECIFIED]: '',
  [ViewerStep.WAITING_IN_LINE]: 'Waiting in line',
  [ViewerStep.FINDING_A_COPY]: 'Finding a copy',
  [ViewerStep.CONNECTING]: 'Connecting',
  [ViewerStep.DOWNLOADING]: 'Downloading',
  [ViewerStep.GETTING_READY_TO_PLAY]: 'Getting ready to play',
  [ViewerStep.FINISHING_UP]: 'Finishing up',
  [ViewerStep.READY]: '',
  [ViewerStep.UNAVAILABLE]: '',
  [ViewerStep.TRYING_ANOTHER_COPY]: 'Trying another copy',
}

// Reads like "Wait for quality · Downloading 42%", in neutral words only.
export function progressText({ mode, step, percent }: JobProgress): string {
  const stepText = [STEP_TEXT[step], percent === undefined ? '' : `${percent}%`]
    .filter(Boolean)
    .join(' ')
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
