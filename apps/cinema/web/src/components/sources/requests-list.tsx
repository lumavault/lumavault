import * as React from 'react'
import {
  ViewerStep,
  type MyRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { ConfirmDialog } from '@lumavault/ui/components/ui/custom/confirm-dialog'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { cn } from '@lumavault/ui/lib/utils'
import type { TitleAudio } from '#/components/sources/audio-language-dialog'
import { AutoQueuedNote } from '#/components/sources/auto-queued-note'
import {
  groupRequests,
  isEndedStep,
  seriesCountLabel,
  seriesStatusSummary,
  useCancelMyRequest,
  type RequestGroup,
  type SeriesRequestGroup,
} from '#/components/sources/my-requests'
import { RowActions, StepText } from '#/components/sources/request-row-actions'
import { SeriesRequestsDialog } from '#/components/sources/series-requests-dialog'
import { useRequestStatuses } from '#/components/sources/use-request-status'
import { TitleArt } from '#/components/title/title-art'
import { CheckIcon, ChevronRightIcon } from 'lucide-react'

const POSTER_CLASS = 'w-11 shrink-0 sm:w-12'

function MovieRequestRow({
  request,
  audio,
  pendingId,
  onCancel,
  onDismiss,
}: {
  request: MyRequest
  audio: TitleAudio | undefined
  pendingId: string | undefined
  onCancel: (request: MyRequest, label: string) => void
  onDismiss: (request: MyRequest) => void
}) {
  const label = request.displayTitle
  const downloading =
    request.step === ViewerStep.DOWNLOADING && request.percent !== undefined

  return (
    <li
      aria-label={label}
      className="flex flex-col gap-3 py-3.5 sm:flex-row sm:items-center sm:gap-5"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3.5">
        <TitleArt
          title={label}
          src={request.posterUrl}
          aspect="poster"
          decorative
          className={POSTER_CLASS}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <TruncatedText className="font-medium">{label}</TruncatedText>
          {request.autoQueued ? <AutoQueuedNote compact /> : null}
          <StepText request={request} />
          {downloading ? (
            <Progress
              value={request.percent ?? null}
              aria-label={`${label} downloaded`}
              className="max-w-xs"
            />
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <RowActions
          request={request}
          audio={audio}
          label={label}
          busy={pendingId === request.id}
          onCancel={() => onCancel(request, label)}
          onDismiss={() => onDismiss(request)}
        />
      </div>
    </li>
  )
}

function SeriesRequestRow({
  group,
  onOpen,
}: {
  group: SeriesRequestGroup
  onOpen: () => void
}) {
  const allReady = group.episodes.every((ep) => ep.step === ViewerStep.READY)

  return (
    <li aria-label={group.seriesTitle} className="py-1">
      <button
        type="button"
        onClick={onOpen}
        className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3.5 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <TitleArt
          title={group.seriesTitle}
          src={group.posterUrl}
          aspect="poster"
          decorative
          className={POSTER_CLASS}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-semibold">{group.seriesTitle}</span>
          <span className="text-xs text-muted-foreground">
            {seriesCountLabel(group)}
          </span>
          <span
            className={cn(
              'inline-flex items-center gap-1.5 text-sm',
              allReady
                ? 'font-semibold text-foreground'
                : 'text-muted-foreground',
            )}
          >
            {allReady ? (
              <CheckIcon aria-hidden className="size-4 text-primary" />
            ) : null}
            {seriesStatusSummary(group.episodes)}
          </span>
        </div>
        <ChevronRightIcon
          aria-hidden
          className="size-5 shrink-0 text-muted-foreground"
        />
      </button>
    </li>
  )
}

// One ended request stands for its whole group, since every episode of a show has the same audio.
function endedTargetOf(group: RequestGroup) {
  const requests = group.kind === 'movie' ? [group.request] : group.episodes
  return requests.find(({ step }) => isEndedStep(step))?.target
}

// The viewer's requests, newest first, with each series opening a compact season and episode dialog.
export function RequestsList({ requests }: { requests: MyRequest[] }) {
  const { cancel, pendingId } = useCancelMyRequest()
  const groups = groupRequests(requests)
  // Tells Request again whether the title still needs its main audio chosen.
  const statuses = useRequestStatuses(
    groups.flatMap((group) => endedTargetOf(group) ?? []),
  )
  const audioOf = (group: RequestGroup) => {
    const target = endedTargetOf(group)
    return target && statuses.audioOf(target)
  }
  const [openSeriesId, setOpenSeriesId] = React.useState<number>()
  const [confirming, setConfirming] = React.useState<{
    request: MyRequest
    label: string
  }>()

  const openSeries = groups.find(
    (group): group is SeriesRequestGroup =>
      group.kind === 'series' && group.tmdbSeriesId === openSeriesId,
  )

  const handleCancel = (request: MyRequest, label: string) =>
    setConfirming({ request, label })
  const handleDismiss = (request: MyRequest) => cancel(request.id)

  return (
    <>
      <ul className="divide-y divide-border">
        {groups.map((group) =>
          group.kind === 'movie' ? (
            <MovieRequestRow
              key={group.request.id}
              request={group.request}
              audio={audioOf(group)}
              pendingId={pendingId}
              onCancel={handleCancel}
              onDismiss={handleDismiss}
            />
          ) : (
            <SeriesRequestRow
              key={`series:${group.tmdbSeriesId}`}
              group={group}
              onOpen={() => setOpenSeriesId(group.tmdbSeriesId)}
            />
          ),
        )}
      </ul>

      <SeriesRequestsDialog
        series={openSeries}
        audio={openSeries && audioOf(openSeries)}
        pendingId={pendingId}
        onClose={() => setOpenSeriesId(undefined)}
        onCancel={handleCancel}
        onDismiss={handleDismiss}
      />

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
