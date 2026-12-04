import * as React from 'react'
import {
  ViewerStep,
  type MyRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { cn } from '@lumavault/ui/lib/utils'
import {
  groupRequests,
  isActiveStep,
  stepLabel,
  useCancelMyRequest,
} from '#/components/sources/my-requests'
import { ReadyLink } from '#/components/sources/ready-link'
import { useRequestTitle } from '#/components/sources/use-request-status'
import { episodeCode } from '#/lib/format'
import { CheckIcon, RotateCcwIcon, XIcon } from 'lucide-react'

const ACTION_CLASS = 'h-9 gap-1.5 px-3 text-sm font-semibold'

function rowLabel(request: MyRequest): string {
  const target = request.target?.target
  return target?.case === 'episode'
    ? episodeCode(target.value.seasonNumber, target.value.episodeNumber)
    : request.displayTitle
}

function StepText({ request }: { request: MyRequest }) {
  const { step } = request
  return (
    <span
      data-step={ViewerStep[step].toLowerCase()}
      className={cn(
        'inline-flex items-center gap-1.5 text-sm',
        step === ViewerStep.READY
          ? 'font-semibold text-foreground'
          : 'text-muted-foreground',
      )}
    >
      {step === ViewerStep.READY ? (
        <CheckIcon aria-hidden className="size-4 text-primary" />
      ) : null}
      {stepLabel(step, request.percent)}
    </span>
  )
}

interface RowActionsProps {
  request: MyRequest
  label: string
  busy: boolean
  onCancel: () => void
  onDismiss: () => void
}

function RowActions({
  request,
  label,
  busy,
  onCancel,
  onDismiss,
}: RowActionsProps) {
  const { request: requestTitle, isPending } = useRequestTitle()
  const target = request.target?.target

  if (isActiveStep(request.step)) {
    return (
      <Button
        variant="secondary"
        disabled={busy}
        aria-label={`Cancel ${label}`}
        onClick={onCancel}
        className={ACTION_CLASS}
      >
        <XIcon aria-hidden className="size-4" />
        Cancel
      </Button>
    )
  }
  return (
    <>
      {request.step === ViewerStep.READY ? (
        <ReadyLink request={request} label={label} className={ACTION_CLASS} />
      ) : null}
      {request.step === ViewerStep.UNAVAILABLE && target ? (
        <Button
          variant="secondary"
          disabled={busy || isPending}
          aria-label={`Request ${label} again`}
          // The new request replaces this one, so the list keeps one row per title.
          onClick={() => requestTitle(target, onDismiss)}
          className={ACTION_CLASS}
        >
          <RotateCcwIcon aria-hidden className="size-4" />
          Request again
        </Button>
      ) : null}
      <Button
        variant="ghost"
        disabled={busy}
        aria-label={`Dismiss ${label}`}
        onClick={onDismiss}
        className={ACTION_CLASS}
      >
        Dismiss
      </Button>
    </>
  )
}

interface RequestRowProps {
  request: MyRequest
  // Prefixes the episode code for screen readers, so "S1 E3" reads with its series.
  seriesTitle?: string
  pendingId: string | undefined
  onCancel: (request: MyRequest, label: string) => void
  onDismiss: (request: MyRequest) => void
}

function RequestRow({
  request,
  seriesTitle,
  pendingId,
  onCancel,
  onDismiss,
}: RequestRowProps) {
  const shortLabel = rowLabel(request)
  const label = seriesTitle ? `${seriesTitle} ${shortLabel}` : shortLabel
  const downloading =
    request.step === ViewerStep.DOWNLOADING && request.percent !== undefined

  return (
    <li
      aria-label={label}
      className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:gap-6"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="truncate font-medium">
          {request.episodeTitle
            ? `${shortLabel} · ${request.episodeTitle}`
            : shortLabel}
        </span>
        <StepText request={request} />
        {downloading ? (
          <Progress
            value={request.percent ?? null}
            aria-label={`${label} downloaded`}
            className="max-w-xs"
          />
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <RowActions
          request={request}
          label={label}
          busy={pendingId === request.id}
          onCancel={() => onCancel(request, label)}
          onDismiss={() => onDismiss(request)}
        />
      </div>
    </li>
  )
}

const LIST_CLASS = 'divide-y divide-border'

// The viewer's requests, newest first, with each series's episodes grouped under it.
export function RequestsList({ requests }: { requests: MyRequest[] }) {
  const { cancel, pendingId } = useCancelMyRequest()
  const [confirming, setConfirming] = React.useState<{
    request: MyRequest
    label: string
  }>()
  const rowProps = {
    pendingId,
    onCancel: (request: MyRequest, label: string) =>
      setConfirming({ request, label }),
    onDismiss: (request: MyRequest) => cancel(request.id),
  }

  return (
    <>
      <ul className={LIST_CLASS}>
        {groupRequests(requests).map((group) =>
          group.kind === 'movie' ? (
            <RequestRow
              key={group.request.id}
              request={group.request}
              {...rowProps}
            />
          ) : (
            <li key={`series:${group.tmdbSeriesId}`} className="py-4">
              <section aria-label={group.seriesTitle}>
                <h2 className="text-lg font-semibold">{group.seriesTitle}</h2>
                <ul className={cn(LIST_CLASS, 'pl-4')}>
                  {group.episodes.map((request) => (
                    <RequestRow
                      key={request.id}
                      request={request}
                      seriesTitle={group.seriesTitle}
                      {...rowProps}
                    />
                  ))}
                </ul>
              </section>
            </li>
          ),
        )}
      </ul>
      <ConfirmDialog
        open={confirming !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirming(undefined)
        }}
        title={`Cancel ${confirming?.label ?? 'this request'}?`}
        description="It leaves your requests. You can request it again later."
        confirmLabel="Cancel request"
        cancelLabel="Keep"
        confirmVariant="destructive"
        isPending={
          confirming !== undefined && pendingId === confirming.request.id
        }
        onConfirm={() => {
          if (confirming) {
            cancel(confirming.request.id, {
              onSettled: () => setConfirming(undefined),
            })
          }
        }}
      />
    </>
  )
}
