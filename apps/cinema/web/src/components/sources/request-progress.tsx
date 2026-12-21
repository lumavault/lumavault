import * as React from 'react'
import {
  RequestMode,
  ViewerStep,
  type TitleLiveStats,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { cn } from '@lumavault/ui/lib/utils'
import { languageName } from '#/components/sources/audio-language-dialog'
import { DownloadStats } from '#/components/sources/download-stats'
import {
  isActiveStep,
  overallProgress,
  stepLabel,
} from '#/components/sources/my-requests'
import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react'

// What is running for a title, from the request status or the relay playback reply.
export interface JobProgress {
  mode: RequestMode
  step: ViewerStep
  percent?: number
  // Set only while queued, from the live stats stream.
  placeInLine?: number
  // Set only while downloading, from the live stats stream.
  live?: TitleLiveStats
  // The job's audio language as an ISO 639-1 code, so a viewer who joined sees what they get.
  audioLanguage?: string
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

// Whether any line of the box is cut off, checked after every render and when the box resizes.
function useCutOff(box: React.RefObject<HTMLElement | null>): boolean {
  const [cutOff, setCutOff] = React.useState(false)
  const check = React.useCallback(() => {
    const lines = box.current?.querySelectorAll<HTMLElement>('.truncate') ?? []
    setCutOff(
      Array.from(lines).some((line) => line.scrollWidth > line.clientWidth),
    )
  }, [box])
  React.useLayoutEffect(check)
  React.useEffect(() => {
    if (!box.current) {
      return
    }
    const observer = new ResizeObserver(check)
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [box, check])
  return cutOff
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
  const box = React.useRef<HTMLSpanElement>(null)
  const [expanded, setExpanded] = React.useState(false)
  const cutOff = useCutOff(box)
  // A fixed width and one fixed-height slot per line keep the box the same size through every
  // step and stats update, so the buttons and text around it never move. Text that does not fit
  // is cut off until the viewer expands the box, which lets every line wrap.
  const line = expanded ? 'break-words' : 'truncate'
  const audioHeight = expanded ? 'min-h-4' : 'h-4'
  const statsHeight = expanded ? 'min-h-5' : 'h-5'
  return (
    <span
      ref={box}
      data-testid="request-progress"
      className={cn(
        'inline-flex w-80 max-w-full flex-col gap-1 text-sm font-medium text-muted-foreground',
        className,
      )}
    >
      <span className="flex items-start gap-1">
        <span className={cn('min-w-0', line)}>{text}</span>
        {cutOff || expanded ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-expanded={expanded}
            aria-label={
              expanded
                ? 'Show less download status'
                : 'Show all download status'
            }
            onClick={() => setExpanded(!expanded)}
            className="shrink-0"
          >
            {expanded ? (
              <ChevronUpIcon aria-hidden className="size-4" />
            ) : (
              <ChevronDownIcon aria-hidden className="size-4" />
            )}
          </Button>
        ) : null}
      </span>
      <span className={cn('text-xs font-normal', audioHeight, line)}>
        {progress?.audioLanguage ? (
          <span data-testid="request-audio">
            {languageName(progress.audioLanguage)} audio
          </span>
        ) : null}
      </span>
      <Progress
        value={overallProgress(step, progress?.percent)}
        aria-label="Downloading to library"
        className="w-28 sm:w-32"
      />
      <span className={cn('flex items-center', statsHeight)}>
        <DownloadStats
          placeInLine={progress?.placeInLine}
          live={progress?.live}
          className={cn(
            'min-w-0 text-xs font-normal',
            expanded ? 'flex-wrap' : 'flex-nowrap',
          )}
          textClassName={cn('tabular-nums', line)}
          buttonClassName="shrink-0"
        />
      </span>
    </span>
  )
}
