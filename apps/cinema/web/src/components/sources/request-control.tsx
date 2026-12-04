import {
  RequestMode,
  RequestStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import {
  RequestProgress,
  type JobProgress,
} from '#/components/sources/request-progress'
import type { RelayMode } from '#/components/sources/use-request-status'
import {
  CheckIcon,
  ClockIcon,
  LoaderCircleIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SparklesIcon,
} from 'lucide-react'

const SIZE_CLASS = {
  lg: 'h-11 gap-2 px-5 text-sm font-semibold',
  sm: 'h-9 gap-1.5 px-3 text-sm font-semibold',
} as const

interface RequestControlProps {
  status: RequestStatus | undefined
  // Requests the title to watch once it is in the library.
  onRequest: () => void
  // Requests the title to watch through the watch page in Play now or Wait for quality. Left out
  // for a season, which only waits.
  onWatch?: (mode: RelayMode) => void
  // What is running for the title, shown while it is on its way.
  progress?: JobProgress
  // What the buttons act on for screen readers, such as "episode 3".
  label?: string
  disabled?: boolean
  size?: keyof typeof SIZE_CLASS
}

const RELAY_MODES: RelayMode[] = [
  RequestMode.ASAP,
  RequestMode.WAIT_FOR_QUALITY,
]

function WatchButton({
  mode,
  onWatch,
  label,
  disabled,
  primary,
  sizeClass,
}: {
  mode: RelayMode
  onWatch: (mode: RelayMode) => void
  label?: string
  disabled: boolean
  primary: boolean
  sizeClass: string
}) {
  const playNow = mode === RequestMode.ASAP
  const ariaLabel = playNow
    ? `Play ${label} now`
    : `Wait for quality for ${label}`
  return (
    <Button
      variant={primary ? 'default' : 'secondary'}
      disabled={disabled}
      aria-label={label ? ariaLabel : undefined}
      onClick={() => onWatch(mode)}
      className={sizeClass}
    >
      {playNow ? (
        <PlayIcon aria-hidden className="size-4 fill-current" />
      ) : (
        <SparklesIcon aria-hidden className="size-4" />
      )}
      {playNow ? 'Play now' : 'Wait for quality'}
    </Button>
  )
}

// Play now, Wait for quality, and When ready buttons, which turn into the request's status once
// pressed.
export function RequestControl({
  status,
  onRequest,
  onWatch,
  progress,
  label,
  disabled = false,
  size = 'lg',
}: RequestControlProps) {
  const sizeClass = SIZE_CLASS[size]
  // The first relay mode a title's job gets keeps it, so only that one is left to join.
  const joinMode = RELAY_MODES.find((mode) => mode === progress?.mode)
  const modes = joinMode === undefined ? RELAY_MODES : [joinMode]
  const watchButtons = onWatch ? (
    <>
      {modes.map((mode, index) => (
        <WatchButton
          key={mode}
          mode={mode}
          onWatch={onWatch}
          label={label}
          // Waits for the status, so a title already on its way is never requested twice by mistake.
          disabled={disabled || status === undefined}
          primary={index === 0}
          sizeClass={sizeClass}
        />
      ))}
    </>
  ) : null

  switch (status) {
    case RequestStatus.REQUESTED:
    case RequestStatus.PREPARING: {
      const preparing = status === RequestStatus.PREPARING
      return (
        <span className="inline-flex flex-wrap items-center gap-3">
          {/* A relay request joins the running download, so it stays on offer. */}
          {watchButtons}
          <Button
            variant="secondary"
            disabled
            data-request-status={preparing ? 'preparing' : 'requested'}
            className={cn(sizeClass, 'disabled:opacity-80')}
          >
            {preparing ? (
              <LoaderCircleIcon
                aria-hidden
                className="size-4 animate-spin motion-reduce:animate-none"
              />
            ) : (
              <ClockIcon aria-hidden className="size-4" />
            )}
            {preparing ? 'Preparing' : 'Requested'}
          </Button>
          {progress ? <RequestProgress progress={progress} /> : null}
        </span>
      )
    }
    case RequestStatus.READY:
      return (
        <span
          data-request-status="ready"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground"
        >
          <CheckIcon aria-hidden className="size-4 text-primary" />
          Ready
        </span>
      )
    case RequestStatus.UNAVAILABLE:
      return (
        <span
          data-request-status="unavailable"
          className="inline-flex flex-wrap items-center gap-3"
        >
          <span className="text-sm font-medium text-muted-foreground">
            Unavailable
          </span>
          {watchButtons}
          <Button
            variant="secondary"
            disabled={disabled}
            aria-label={label ? `Request ${label} again` : undefined}
            onClick={onRequest}
            className={sizeClass}
          >
            <RotateCcwIcon aria-hidden className="size-4" />
            Request again
          </Button>
        </span>
      )
    default:
      return (
        <span
          data-request-status="not-requested"
          className="inline-flex flex-wrap items-center gap-3"
        >
          {watchButtons}
          <Button
            variant={watchButtons ? 'secondary' : 'default'}
            disabled={disabled || status === undefined}
            aria-label={label ? `Request ${label} when ready` : undefined}
            onClick={onRequest}
            className={sizeClass}
          >
            <PlusIcon aria-hidden className="size-4" />
            When ready
          </Button>
        </span>
      )
  }
}
