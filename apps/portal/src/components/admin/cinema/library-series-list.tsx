import * as React from 'react'
import { createClient } from '@connectrpc/connect'
import {
  CinemaService,
  type MediaFile,
  type SeriesSummary,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { Checkbox } from '@lumavault/ui/components/ui/checkbox'
import {
  CursorPagination,
  useCursorPagination,
} from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { TruncatedText } from '@lumavault/ui/components/ui/custom/truncated-text'
import { Input } from '@lumavault/ui/components/ui/input'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useDebouncedSearch } from '@lumavault/ui/hooks/use-debounced-search'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { useQuery, useTransport } from '@lumavault/ui/rpc'
import { episodeCode } from '#/components/admin/cinema/match-target'
import {
  BackfillBadge,
  FileActionsMenu,
  type MediaFileActions,
} from '#/components/admin/cinema/media-files-columns'
import { MediaPoster } from '#/components/admin/cinema/media-poster'
import { formatDate, rpcErrorMessage } from '#/lib/format'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  Trash2Icon,
  TvIcon,
  XIcon,
} from 'lucide-react'
import { toast } from 'sonner'

const SERIES_EPISODES_PAGE_SIZE = 100

interface SeasonGroup {
  seasonNumber: number
  files: MediaFile[]
  totalBytes: bigint
}

function groupEpisodesBySeason(files: MediaFile[]): SeasonGroup[] {
  const bySeason = new Map<number, MediaFile[]>()
  for (const file of files) {
    if (file.match.case !== 'episode') continue
    const season = file.match.value.seasonNumber
    const list = bySeason.get(season)
    if (list) {
      list.push(file)
    } else {
      bySeason.set(season, [file])
    }
  }
  return [...bySeason.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seasonNumber, seasonFiles]) => {
      const sorted = [...seasonFiles].sort((a, b) => {
        const aEp = a.match.case === 'episode' ? a.match.value.episodeNumber : 0
        const bEp = b.match.case === 'episode' ? b.match.value.episodeNumber : 0
        return aEp - bEp
      })
      const totalBytes = sorted.reduce((sum, f) => sum + f.sizeBytes, 0n)
      return { seasonNumber, files: sorted, totalBytes }
    })
}

function seasonLabel(seasonNumber: number): string {
  return seasonNumber === 0 ? 'Specials' : `Season ${seasonNumber}`
}

function episodeCountLabel(count: number): string {
  return count === 1 ? '1 episode' : `${count} episodes`
}

function SeriesEpisodesPanel({
  seriesId,
  actions,
  onDeleteFiles,
}: {
  seriesId: string
  actions: MediaFileActions
  onDeleteFiles: (files: MediaFile[]) => void
}) {
  const pagination = useCursorPagination()
  const [expandedSeasons, setExpandedSeasons] = React.useState<
    ReadonlySet<number>
  >(() => new Set())
  const [selectedSeasons, setSelectedSeasons] = React.useState<
    ReadonlySet<number>
  >(() => new Set())

  const episodesQuery = useQuery(
    CinemaService.method.listMediaFiles,
    {
      seriesId,
      pageSize: SERIES_EPISODES_PAGE_SIZE,
      pageToken: pagination.pageToken,
    },
    { placeholderData: (previous) => previous },
  )

  if (episodesQuery.isPending) {
    return (
      <div className="flex flex-col gap-2 border-t bg-muted/30 px-4 py-3 pl-11">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    )
  }

  if (episodesQuery.error) {
    return (
      <div className="border-t bg-muted/30 px-4 py-3 pl-11">
        <StatusAlert
          variant="destructive"
          description={rpcErrorMessage(
            episodesQuery.error,
            'Could not load episodes.',
          )}
        />
      </div>
    )
  }

  const seasons = groupEpisodesBySeason(episodesQuery.data.files)
  if (seasons.length === 0) {
    return (
      <div className="border-t bg-muted/30 px-4 py-4 pl-11 text-sm text-muted-foreground">
        No episode files found for this series.
      </div>
    )
  }

  const visibleSelectedSeasons = seasons.filter((s) =>
    selectedSeasons.has(s.seasonNumber),
  )
  const allSeasonsSelected =
    seasons.length > 0 && visibleSelectedSeasons.length === seasons.length
  const someSeasonsSelected =
    visibleSelectedSeasons.length > 0 && !allSeasonsSelected
  const allSeasonsExpanded = seasons.every((s) =>
    expandedSeasons.has(s.seasonNumber),
  )

  function toggleSeasonExpanded(seasonNumber: number) {
    setExpandedSeasons((current) => {
      const next = new Set(current)
      if (next.has(seasonNumber)) {
        next.delete(seasonNumber)
      } else {
        next.add(seasonNumber)
      }
      return next
    })
  }

  function toggleSeasonSelected(seasonNumber: number, checked: boolean) {
    setSelectedSeasons((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(seasonNumber)
      } else {
        next.delete(seasonNumber)
      }
      return next
    })
  }

  function toggleAllSeasonsSelected(checked: boolean) {
    setSelectedSeasons(
      checked ? new Set(seasons.map((s) => s.seasonNumber)) : new Set(),
    )
  }

  function toggleAllSeasonsExpanded() {
    setExpandedSeasons(
      allSeasonsExpanded
        ? new Set()
        : new Set(seasons.map((s) => s.seasonNumber)),
    )
  }

  function deleteSelectedSeasons() {
    const files = visibleSelectedSeasons.flatMap((s) => s.files)
    if (files.length === 0) return
    setSelectedSeasons(new Set())
    onDeleteFiles(files)
  }

  return (
    <div className="flex flex-col gap-3 border-t bg-muted/30 px-4 py-3 pl-11">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Checkbox
            aria-label="Select all seasons"
            checked={allSeasonsSelected}
            indeterminate={someSeasonsSelected}
            onCheckedChange={(checked) =>
              toggleAllSeasonsSelected(Boolean(checked))
            }
          />
          <span>
            {visibleSelectedSeasons.length > 0
              ? `${visibleSelectedSeasons.length} selected`
              : `${seasons.length} ${seasons.length === 1 ? 'season' : 'seasons'}`}
          </span>
        </label>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={toggleAllSeasonsExpanded}
          >
            {allSeasonsExpanded ? 'Collapse all seasons' : 'Expand all seasons'}
          </Button>
          {visibleSelectedSeasons.length > 0 ? (
            <Button
              type="button"
              variant="destructive"
              size="xs"
              onClick={deleteSelectedSeasons}
            >
              <Trash2Icon data-icon="inline-start" />
              Delete selected seasons
            </Button>
          ) : null}
        </div>
      </div>

      <ul className="divide-y rounded-md border bg-background">
        {seasons.map((season) => {
          const label = seasonLabel(season.seasonNumber)
          const isExpanded = expandedSeasons.has(season.seasonNumber)
          const isSelected = selectedSeasons.has(season.seasonNumber)
          return (
            <li key={season.seasonNumber}>
              <div className="flex items-center gap-2 px-3 py-2">
                <Checkbox
                  aria-label={`Select ${label}`}
                  checked={isSelected}
                  onCheckedChange={(checked) =>
                    toggleSeasonSelected(season.seasonNumber, Boolean(checked))
                  }
                />
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => toggleSeasonExpanded(season.seasonNumber)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-sm py-0.5 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {isExpanded ? (
                    <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <span className="text-sm font-medium">{label}</span>
                  <span className="lv-num text-xs text-muted-foreground">
                    {episodeCountLabel(season.files.length)}
                  </span>
                  <span
                    aria-hidden="true"
                    className="text-xs text-muted-foreground"
                  >
                    ·
                  </span>
                  <span className="lv-num text-xs text-muted-foreground">
                    {formatBytes(season.totalBytes)}
                  </span>
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${label}`}
                  onClick={() => onDeleteFiles(season.files)}
                >
                  <Trash2Icon />
                </Button>
              </div>

              {isExpanded ? (
                <section aria-label={label} className="border-t bg-muted/20">
                  <ul className="divide-y pl-7">
                    {season.files.map((file) => {
                      const ep =
                        file.match.case === 'episode'
                          ? file.match.value
                          : undefined
                      const code = ep
                        ? episodeCode(ep.seasonNumber, ep.episodeNumber)
                        : ''
                      return (
                        <li
                          key={file.id}
                          className="flex items-center gap-3 px-3 py-2"
                        >
                          {code ? (
                            <Badge
                              variant="secondary"
                              className="lv-num shrink-0 font-mono"
                            >
                              {code}
                            </Badge>
                          ) : null}
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <TruncatedText className="text-sm font-medium">
                              {ep?.episodeTitle || file.filename}
                            </TruncatedText>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                              <span className="lv-num">
                                {formatBytes(file.sizeBytes)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="lv-num">
                                {formatDate(file.addedAt)}
                              </span>
                              <span aria-hidden="true">·</span>
                              <TruncatedText>{file.filename}</TruncatedText>
                            </div>
                          </div>
                          <BackfillBadge state={file.backfillState} />
                          <FileActionsMenu file={file} actions={actions} />
                        </li>
                      )
                    })}
                  </ul>
                </section>
              ) : null}
            </li>
          )
        })}
      </ul>

      <CursorPagination
        hasPrevious={pagination.hasPrevious}
        nextPageToken={episodesQuery.data.nextPageToken}
        onPrevious={pagination.goPrevious}
        onNext={pagination.goNext}
      />
    </div>
  )
}

interface LibrarySeriesListProps {
  query: string
  onQueryChange: (query: string) => void
  series: SeriesSummary[]
  isPending: boolean
  errorMessage: string | undefined
  hasPrevious: boolean
  nextPageToken: string
  onPrevious: () => void
  onNext: (token: string) => void
  actions: MediaFileActions
  onDeleteFiles: (files: MediaFile[]) => void
}

export function LibrarySeriesList({
  query,
  onQueryChange,
  series,
  isPending,
  errorMessage,
  hasPrevious,
  nextPageToken,
  onPrevious,
  onNext,
  actions,
  onDeleteFiles,
}: LibrarySeriesListProps) {
  const transport = useTransport()
  const cinemaClient = React.useMemo(
    () => createClient(CinemaService, transport),
    [transport],
  )
  const searchBox = useDebouncedSearch(query, onQueryChange)
  const [expandedIds, setExpandedIds] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const [selectedSeriesIds, setSelectedSeriesIds] = React.useState<
    ReadonlySet<string>
  >(() => new Set())
  const [isLoadingDelete, setIsLoadingDelete] = React.useState(false)

  const visibleSelectedSeries = series.filter((item) =>
    selectedSeriesIds.has(item.id),
  )
  const allSeriesSelected =
    series.length > 0 && visibleSelectedSeries.length === series.length
  const someSeriesSelected =
    visibleSelectedSeries.length > 0 && !allSeriesSelected

  function toggleSeries(seriesId: string) {
    setExpandedIds((current) => {
      const next = new Set(current)
      if (next.has(seriesId)) {
        next.delete(seriesId)
      } else {
        next.add(seriesId)
      }
      return next
    })
  }

  function toggleSeriesSelected(seriesId: string, checked: boolean) {
    setSelectedSeriesIds((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(seriesId)
      } else {
        next.delete(seriesId)
      }
      return next
    })
  }

  function toggleAllSeriesSelected(checked: boolean) {
    setSelectedSeriesIds(
      checked ? new Set(series.map((item) => item.id)) : new Set(),
    )
  }

  async function deleteShows(targets: SeriesSummary[]) {
    if (targets.length === 0) return
    setIsLoadingDelete(true)
    try {
      const files: MediaFile[] = []
      for (const show of targets) {
        let pageToken = ''
        do {
          const response = await cinemaClient.listMediaFiles({
            seriesId: show.id,
            pageSize: SERIES_EPISODES_PAGE_SIZE,
            pageToken,
          })
          files.push(...response.files)
          pageToken = response.nextPageToken
        } while (pageToken)
      }
      if (files.length === 0) {
        toast.error('No episode files found to delete.')
        return
      }
      setSelectedSeriesIds(new Set())
      onDeleteFiles(files)
    } catch (err) {
      toast.error('Could not load episode files for deletion.', {
        description: rpcErrorMessage(err, 'Failed to load series files.'),
      })
    } finally {
      setIsLoadingDelete(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <form
          role="search"
          className="relative w-full max-w-sm"
          onSubmit={(event) => {
            event.preventDefault()
            searchBox.submit()
          }}
        >
          <Input
            type="search"
            value={searchBox.draft}
            onChange={(event) => searchBox.setDraft(event.target.value)}
            placeholder="Search series"
            aria-label="Search series"
            className={searchBox.draft ? 'pr-8' : undefined}
          />
          {searchBox.draft ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Clear"
              className="absolute top-1/2 right-1.5 -translate-y-1/2"
              onClick={searchBox.clear}
            >
              <XIcon />
            </Button>
          ) : null}
        </form>

        {visibleSelectedSeries.length > 0 ? (
          <LoadingButton
            type="button"
            variant="destructive"
            size="sm"
            loading={isLoadingDelete}
            onClick={() => void deleteShows(visibleSelectedSeries)}
          >
            <Trash2Icon data-icon="inline-start" />
            Delete selected shows ({visibleSelectedSeries.length})
          </LoadingButton>
        ) : null}
      </div>

      {isPending ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-18 w-full" />
          <Skeleton className="h-18 w-full" />
          <Skeleton className="h-18 w-full" />
        </div>
      ) : errorMessage ? (
        <StatusAlert variant="destructive" description={errorMessage} />
      ) : series.length === 0 ? (
        <EmptyState
          icon={<TvIcon />}
          title={
            query
              ? 'No series match this search.'
              : 'No matched series in the library yet.'
          }
          description={
            query
              ? 'Try another title, or clear the search.'
              : 'Series appear here once their episodes are in the library.'
          }
        />
      ) : (
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
            <Checkbox
              aria-label="Select all shows on this page"
              checked={allSeriesSelected}
              indeterminate={someSeriesSelected}
              onCheckedChange={(checked) =>
                toggleAllSeriesSelected(Boolean(checked))
              }
            />
            <span>
              {visibleSelectedSeries.length > 0
                ? `${visibleSelectedSeries.length} selected`
                : 'Select all shows'}
            </span>
          </label>
          <ul className="divide-y rounded-md border">
            {series.map((item) => {
              const isExpanded = expandedIds.has(item.id)
              const isSelected = selectedSeriesIds.has(item.id)
              return (
                <li key={item.id}>
                  <div className="flex items-center gap-3 px-4 py-3">
                    <Checkbox
                      aria-label={`Select ${item.title}`}
                      checked={isSelected}
                      onCheckedChange={(checked) =>
                        toggleSeriesSelected(item.id, Boolean(checked))
                      }
                    />
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => toggleSeries(item.id)}
                      className="flex min-w-0 flex-1 items-center gap-3 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {isExpanded ? (
                        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                      )}
                      <MediaPoster
                        title={item.title}
                        kind="series"
                        posterUrl={item.posterUrl}
                        compact
                        className="w-10 rounded"
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-baseline gap-1.5">
                          <span className="truncate font-medium">
                            {item.title}
                          </span>
                          {item.firstAirYear ? (
                            <span className="lv-num shrink-0 text-sm text-muted-foreground">
                              ({item.firstAirYear})
                            </span>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                          <span className="lv-num font-medium text-foreground">
                            {formatBytes(item.totalSizeBytes)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="lv-num">
                            {episodeCountLabel(item.totalEpisodeCount)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="lv-num">
                            {formatDate(item.addedAt)}
                          </span>
                        </div>
                      </div>
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete ${item.title}`}
                      disabled={isLoadingDelete}
                      onClick={() => void deleteShows([item])}
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                  {isExpanded ? (
                    <SeriesEpisodesPanel
                      seriesId={item.id}
                      actions={actions}
                      onDeleteFiles={onDeleteFiles}
                    />
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <CursorPagination
        hasPrevious={hasPrevious}
        nextPageToken={nextPageToken}
        onPrevious={() => {
          setSelectedSeriesIds(new Set())
          onPrevious()
        }}
        onNext={(token) => {
          setSelectedSeriesIds(new Set())
          onNext(token)
        }}
      />
    </div>
  )
}
