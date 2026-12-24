import {
  ViewerStep,
  type MyRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import { useAudioQuestion } from '#/components/sources/audio-language-dialog'
import {
  cancelledLabel,
  isActiveStep,
  isEndedStep,
  stepLabel,
} from '#/components/sources/my-requests'
import { ReadyLink } from '#/components/sources/ready-link'
import {
  useRequestTitle,
  type RequestStatuses,
} from '#/components/sources/use-request-status'
import { CheckIcon, RotateCcwIcon, XIcon } from 'lucide-react'

const ACTION_CLASS = 'h-9 gap-1.5 px-3 text-sm font-semibold'
const COMPACT_ACTION_CLASS = 'h-8 gap-1 px-2.5 text-xs font-semibold'

export function StepText({
  request,
  compact = false,
}: {
  request: MyRequest
  compact?: boolean
}) {
  const { step } = request
  return (
    <span
      data-step={ViewerStep[step].toLowerCase()}
      className={cn(
        'inline-flex items-center gap-1.5',
        compact ? 'text-xs' : 'text-sm',
        step === ViewerStep.READY
          ? 'font-semibold text-foreground'
          : 'text-muted-foreground',
      )}
    >
      {step === ViewerStep.READY ? (
        <CheckIcon
          aria-hidden
          className={cn('text-primary', compact ? 'size-3.5' : 'size-4')}
        />
      ) : null}
      {step === ViewerStep.CANCELLED
        ? cancelledLabel(request.cancelledBy)
        : stepLabel(step)}
    </span>
  )
}

export interface RowActionsProps {
  request: MyRequest
  // Covers every ended request on the page. Until it loads, Request again stays disabled.
  statuses: RequestStatuses
  label: string
  busy: boolean
  compact?: boolean
  onCancel: () => void
  onDismiss: () => void
}

export function RowActions({
  request,
  statuses,
  label,
  busy,
  compact = false,
  onCancel,
  onDismiss,
}: RowActionsProps) {
  const { request: requestTitle, isPending } = useRequestTitle()
  const target = request.target?.target
  const { ask, dialog } = useAudioQuestion(
    target?.case === 'tmdbMovieId' ? 'movie' : 'series',
    request.target && statuses.audioOf(request.target),
  )
  const actionClass = compact ? COMPACT_ACTION_CLASS : ACTION_CLASS
  const iconClass = compact ? 'size-3.5' : 'size-4'

  if (isActiveStep(request.step)) {
    return (
      <Button
        variant="secondary"
        disabled={busy}
        aria-label={`Cancel ${label}`}
        onClick={onCancel}
        className={actionClass}
      >
        <XIcon aria-hidden className={iconClass} />
        Cancel
      </Button>
    )
  }
  return (
    <>
      {request.step === ViewerStep.READY ? (
        <ReadyLink request={request} label={label} className={actionClass} />
      ) : null}
      {isEndedStep(request.step) && request.target && target ? (
        <>
          <Button
            variant="secondary"
            disabled={
              busy ||
              isPending ||
              statuses.statusOf(request.target) === undefined
            }
            aria-label={`Request ${label} again`}
            // The new request replaces this one, so the list keeps one row per title.
            onClick={() =>
              ask((audioLanguage) =>
                requestTitle(target, audioLanguage, onDismiss),
              )
            }
            className={actionClass}
          >
            <RotateCcwIcon aria-hidden className={iconClass} />
            Request again
          </Button>
          {dialog}
        </>
      ) : null}
      <Button
        variant="ghost"
        disabled={busy}
        aria-label={`Dismiss ${label}`}
        onClick={onDismiss}
        className={actionClass}
      >
        Dismiss
      </Button>
    </>
  )
}
