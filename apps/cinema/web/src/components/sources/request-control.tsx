import { RequestStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import {
  CheckIcon,
  ClockIcon,
  LoaderCircleIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
} from 'lucide-react'

const SIZE_CLASS = {
  lg: 'h-11 gap-2 px-5 text-sm font-semibold',
  sm: 'h-9 gap-1.5 px-3 text-sm font-semibold',
} as const

interface RequestControlProps {
  status: RequestStatus | undefined
  // Requests the title to watch once it is in the library.
  onRequest: () => void
  // Requests the title to watch right away. Left out for a season, which only waits.
  onPlayNow?: () => void
  // What the buttons act on for screen readers, such as "episode 3".
  label?: string
  disabled?: boolean
  size?: keyof typeof SIZE_CLASS
}

function PlayNowButton({
  onPlayNow,
  label,
  disabled,
  sizeClass,
}: {
  onPlayNow: () => void
  label?: string
  disabled: boolean
  sizeClass: string
}) {
  return (
    <Button
      disabled={disabled}
      aria-label={label ? `Play ${label} now` : undefined}
      onClick={onPlayNow}
      className={sizeClass}
    >
      <PlayIcon aria-hidden className="size-4 fill-current" />
      Play now
    </Button>
  )
}

// Play now and When ready buttons, which turn into the request's status once pressed.
export function RequestControl({
  status,
  onRequest,
  onPlayNow,
  label,
  disabled = false,
  size = 'lg',
}: RequestControlProps) {
  const sizeClass = SIZE_CLASS[size]
  // Waits for the status, so a title already on its way is never requested twice by mistake.
  const playNow = onPlayNow ? (
    <PlayNowButton
      onPlayNow={onPlayNow}
      label={label}
      disabled={disabled || status === undefined}
      sizeClass={sizeClass}
    />
  ) : null

  switch (status) {
    case RequestStatus.REQUESTED:
    case RequestStatus.PREPARING: {
      const preparing = status === RequestStatus.PREPARING
      return (
        <span className="inline-flex flex-wrap items-center gap-3">
          {/* A Play now request joins the running download, so it stays on offer. */}
          {playNow}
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
          {playNow}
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
          {playNow}
          <Button
            variant={playNow ? 'secondary' : 'default'}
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
