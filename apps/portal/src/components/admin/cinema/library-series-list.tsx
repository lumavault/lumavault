import * as React from 'react'
import {
  CinemaService,
  type MediaFile,
  type SeriesSummary,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  CursorPagination,
  useCursorPagination,
} from '@lumavault/ui/components/ui/custom/cursor-pagination'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Input } from '@lumavault/ui/components/ui/input'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useDebouncedSearch } from '@lumavault/ui/hooks/use-debounced-search'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { useQuery } from '@lumavault/ui/rpc'
import { episodeCode } from '#/components/admin/cinema/match-target'
import {
  FileActionsMenu,
  type MediaFileActions,
} from '#/components/admin/cinema/media-files-columns'
import { formatDate, rpcErrorMessage } from '#/lib/format'
import { ChevronDownIcon, ChevronRightIcon, TvIcon, XIcon } from 'lucide-react'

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

function SeriesPoster({ url, title }: { url: string; title: string }) {
  if (url) {
    return (
      <img
        src={url}
        alt=""
        aria-label={title}
        className="h-14 w-10 shrink-0 rounded border object-cover"
      />
    )
  }
  return (
    <div
      aria-hidden="true"
      className="flex h-14 w-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground"
    >
      <TvIcon className="size-4" />
    </div>
  )
}

function SeriesEpisodesPanel({
  seriesId,
  actions,
}: {
  seriesId: string
  actions: MediaFileActions
}) {
  const pagination = useCursorPagination()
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

  return (
    <div className="flex flex-col gap-4 border-t bg-muted/30 px-4 py-3 pl-11">
      {seasons.map((season) => (
        <section
          key={season.seasonNumber}
          aria-label={seasonLabel(season.seasonNumber)}
          className="flex flex-col gap-1.5"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span>{seasonLabel(season.seasonNumber)}</span>
            <span aria-hidden="true">·</span>
            <span>{episodeCountLabel(season.files.length)}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {formatBytes(season.totalBytes)}
            </span>
          </div>
          <ul className="divide-y rounded-md border bg-background">
            {season.files.map((file) => {
              const ep =
                file.match.case === 'episode' ? file.match.value : undefined
              const code = ep
                ? episodeCode(ep.seasonNumber, ep.episodeNumber)
                : ''
              return (
                <li key={file.id} className="flex items-center gap-3 px-3 py-2">
                  {code ? (
                    <Badge
                      variant="secondary"
                      className="shrink-0 font-mono tabular-nums"
                    >
                      {code}
                    </Badge>
                  ) : null}
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium">
                      {ep?.episodeTitle || file.filename}
                    </span>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        {formatBytes(file.sizeBytes)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDate(file.addedAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{file.filename}</span>
                    </div>
                  </div>
                  <FileActionsMenu file={file} actions={actions} />
                </li>
              )
            })}
          </ul>
        </section>
      ))}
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
}: LibrarySeriesListProps) {
  const searchBox = useDebouncedSearch(query, onQueryChange)
  const [expandedIds, setExpandedIds] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  )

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

  return (
    <div className="flex flex-col gap-4">
      <form
        role="search"
        className="relative max-w-sm"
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
        />
      ) : (
        <ul className="divide-y rounded-md border">
          {series.map((item) => {
            const isExpanded = expandedIds.has(item.id)
            return (
              <li key={item.id}>
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => toggleSeries(item.id)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {isExpanded ? (
                    <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <SeriesPoster url={item.posterUrl} title={item.title} />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-baseline gap-1.5">
                      <span className="truncate font-medium">{item.title}</span>
                      {item.firstAirYear ? (
                        <span className="shrink-0 text-sm text-muted-foreground">
                          ({item.firstAirYear})
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      <span>{episodeCountLabel(item.totalEpisodeCount)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDate(item.addedAt)}</span>
                    </div>
                  </div>
                </button>
                {isExpanded ? (
                  <SeriesEpisodesPanel seriesId={item.id} actions={actions} />
                ) : null}
              </li>
            )
          })}
        </ul>
      )}

      <CursorPagination
        hasPrevious={hasPrevious}
        nextPageToken={nextPageToken}
        onPrevious={onPrevious}
        onNext={onNext}
      />
    </div>
  )
}
