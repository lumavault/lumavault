import * as React from 'react'
import {
  ViewerStep,
  type MyRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { Progress } from '@lumavault/ui/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import { AutoQueuedNote } from '#/components/sources/auto-queued-note'
import {
  seriesCountLabel,
  seriesStatusSummary,
  type RequestedSeason,
  type SeriesRequestGroup,
} from '#/components/sources/my-requests'
import { RowActions, StepText } from '#/components/sources/request-row-actions'
import type { RequestStatuses } from '#/components/sources/use-request-status'
import { TitleArt } from '#/components/title/title-art'
import { episodeCode } from '#/lib/format'
import { seasonLabel } from '#/lib/series'

interface SeriesRequestsDialogProps {
  series: SeriesRequestGroup | undefined
  statuses: RequestStatuses
  pendingId: string | undefined
  onClose: () => void
  onCancel: (request: MyRequest, label: string) => void
  onDismiss: (request: MyRequest) => void
}

function SeasonPicker({
  seasons,
  season,
  onSeasonChange,
}: {
  seasons: RequestedSeason[]
  season: RequestedSeason
  onSeasonChange: (seasonNumber: number) => void
}) {
  if (seasons.length < 2) {
    return (
      <h3 className="text-sm font-semibold">
        {seasonLabel(season.seasonNumber)}
      </h3>
    )
  }
  const items = Object.fromEntries(
    seasons.map((candidate) => [
      String(candidate.seasonNumber),
      seasonLabel(candidate.seasonNumber),
    ]),
  )
  return (
    <Select
      items={items}
      value={String(season.seasonNumber)}
      onValueChange={(value) => onSeasonChange(Number(value))}
    >
      <SelectTrigger aria-label="Season" className="h-9 w-40 text-sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {seasons.map((candidate) => (
            <SelectItem
              key={candidate.seasonNumber}
              value={String(candidate.seasonNumber)}
            >
              {seasonLabel(candidate.seasonNumber)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function CompactEpisodeRow({
  request,
  statuses,
  seriesTitle,
  pendingId,
  onCancel,
  onDismiss,
}: {
  request: MyRequest
  statuses: RequestStatuses
  seriesTitle: string
  pendingId: string | undefined
  onCancel: (request: MyRequest, label: string) => void
  onDismiss: (request: MyRequest) => void
}) {
  const target =
    request.target?.target.case === 'episode'
      ? request.target.target.value
      : undefined
  const seasonNumber = target?.seasonNumber ?? 0
  const episodeNumber = target?.episodeNumber ?? 0
  const code = episodeCode(seasonNumber, episodeNumber)
  const label = `${seriesTitle} ${code}`
  const title = request.episodeTitle || code
  const downloading =
    request.step === ViewerStep.DOWNLOADING && request.percent !== undefined

  return (
    <li aria-label={label} className="flex items-center gap-3 py-2.5 sm:gap-4">
      <TitleArt
        title={title}
        src={request.stillUrl}
        aspect="backdrop"
        decorative
        className="w-24 shrink-0 sm:w-28"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-sm font-medium">
          <span className="text-muted-foreground">{episodeNumber}.</span>{' '}
          {title}
        </span>
        {request.autoQueued ? <AutoQueuedNote compact /> : null}
        <StepText request={request} compact />
        {downloading ? (
          <Progress
            value={request.percent ?? null}
            aria-label={`${label} downloaded`}
            className="max-w-48"
          />
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <RowActions
          request={request}
          statuses={statuses}
          label={label}
          compact
          busy={pendingId === request.id}
          onCancel={() => onCancel(request, label)}
          onDismiss={() => onDismiss(request)}
        />
      </div>
    </li>
  )
}

// Compact season picker and episode list for one requested series.
export function SeriesRequestsDialog({
  series,
  statuses,
  pendingId,
  onClose,
  onCancel,
  onDismiss,
}: SeriesRequestsDialogProps) {
  const [chosenSeason, setChosenSeason] = React.useState<number>()

  React.useEffect(() => {
    setChosenSeason(undefined)
  }, [series?.tmdbSeriesId])

  const season = series
    ? (series.seasons.find(
        (candidate) => candidate.seasonNumber === chosenSeason,
      ) ?? series.seasons[0])
    : undefined

  return (
    <Dialog
      open={series !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 overflow-hidden p-5 sm:max-w-2xl">
        {series && season ? (
          <>
            <DialogHeader className="pr-8">
              <div className="flex items-center gap-3.5">
                <TitleArt
                  title={series.seriesTitle}
                  src={series.posterUrl}
                  aspect="poster"
                  decorative
                  className="w-12 shrink-0"
                />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <DialogTitle className="truncate text-lg font-semibold leading-tight">
                    {series.seriesTitle}
                  </DialogTitle>
                  <DialogDescription className="text-xs">
                    {seriesCountLabel(series)} ·{' '}
                    {seriesStatusSummary(series.episodes)}
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>

            <div className="flex flex-wrap items-center gap-3">
              <SeasonPicker
                seasons={series.seasons}
                season={season}
                onSeasonChange={setChosenSeason}
              />
              <span className="text-xs font-medium text-muted-foreground">
                {seriesStatusSummary(season.episodes)}
              </span>
            </div>

            <ol
              aria-label="Episodes"
              className="min-h-0 flex-1 divide-y divide-border overflow-y-auto pr-1"
            >
              {season.episodes.map((request) => (
                <CompactEpisodeRow
                  key={request.id}
                  request={request}
                  statuses={statuses}
                  seriesTitle={series.seriesTitle}
                  pendingId={pendingId}
                  onCancel={onCancel}
                  onDismiss={onDismiss}
                />
              ))}
            </ol>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
