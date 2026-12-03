import { RequestStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import {
  CheckIcon,
  ClockIcon,
  LoaderCircleIcon,
  PlusIcon,
  RotateCcwIcon,
} from 'lucide-react'

const SIZE_CLASS = {
  lg: 'h-11 gap-2 px-5 text-sm font-semibold',
  sm: 'h-9 gap-1.5 px-3 text-sm font-semibold',
} as const

interface RequestControlProps {
  status: RequestStatus | undefined
  onRequest: () => void
  // Screen reader name of the Request button, such as "Request episode 3".
  label?: string
  disabled?: boolean
  size?: keyof typeof SIZE_CLASS
}

// The Request button, which turns into the request's status once pressed.
export function RequestControl({
  status,
  onRequest,
  label,
  disabled = false,
  size = 'lg',
}: RequestControlProps) {
  const sizeClass = SIZE_CLASS[size]

  switch (status) {
    case RequestStatus.REQUESTED:
    case RequestStatus.PREPARING: {
      const preparing = status === RequestStatus.PREPARING
      return (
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
          className="inline-flex items-center gap-3"
        >
          <span className="text-sm font-medium text-muted-foreground">
            Unavailable
          </span>
          <Button
            variant="secondary"
            disabled={disabled}
            aria-label={label ? `${label} again` : undefined}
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
        <Button
          // Waits for the status, so a title already on its way is never requested twice by mistake.
          disabled={disabled || status === undefined}
          aria-label={label}
          data-request-status="not-requested"
          onClick={onRequest}
          className={sizeClass}
        >
          <PlusIcon aria-hidden className="size-4" />
          Request
        </Button>
      )
  }
}
