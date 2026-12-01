import * as React from 'react'
import {
  CatalogKind,
  CinemaService,
  type CatalogSearchResult,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { Button } from '@lumavault/ui/components/ui/button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { Input } from '@lumavault/ui/components/ui/input'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useQuery } from '@lumavault/ui/rpc'
import {
  catalogErrorMessage,
  type MatchTarget,
} from '#/components/admin/cinema/match-target'
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from 'lucide-react'

export type PickerStep =
  | { step: 'search' }
  | { step: 'seasons'; series: CatalogSearchResult }
  | { step: 'episodes'; series: CatalogSearchResult; seasonNumber: number }

const OPTION_CLASS =
  'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:ring-1 aria-pressed:ring-primary'

function OptionList({ children }: { children: React.ReactNode }) {
  return (
    <ul className="-mx-1 flex max-h-80 flex-col gap-0.5 overflow-y-auto p-1">
      {children}
    </ul>
  )
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
    </div>
  )
}

function BackButton({
  label,
  onClick,
}: {
  label: string
  onClick: () => void
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="self-start"
      onClick={onClick}
    >
      <ChevronLeftIcon data-icon="inline-start" />
      {label}
    </Button>
  )
}

function seasonName(seasonNumber: number, name: string): string {
  return name || (seasonNumber === 0 ? 'Specials' : `Season ${seasonNumber}`)
}

interface SearchStepProps {
  initialQuery: string
  query: string
  onQueryChange: (query: string) => void
  selected: MatchTarget | null
  onSelect: (target: MatchTarget) => void
  onOpenSeries: (series: CatalogSearchResult) => void
}

export function SearchStep({
  initialQuery,
  query,
  onQueryChange,
  selected,
  onSelect,
  onOpenSeries,
}: SearchStepProps) {
  const [draft, setDraft] = React.useState(query || initialQuery)
  const search = useQuery(
    CinemaService.method.searchCatalog,
    { query },
    { enabled: query !== '' },
  )

  return (
    <div className="flex flex-col gap-3">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          onQueryChange(draft.trim())
        }}
      >
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Search movies and series"
          aria-label="Search TMDB"
        />
        <Button type="submit" variant="outline">
          <SearchIcon data-icon="inline-start" />
          Search
        </Button>
      </form>

      {query === '' ? null : search.isPending ? (
        <ListSkeleton />
      ) : search.error ? (
        <StatusAlert
          variant="destructive"
          description={catalogErrorMessage(
            search.error,
            'Could not search TMDB.',
          )}
        />
      ) : search.data.results.length === 0 ? (
        <p className="py-6 text-center text-muted-foreground">
          Nothing on TMDB matches “{query}”.
        </p>
      ) : (
        <OptionList>
          {search.data.results.map((result) => {
            const isSeries = result.kind === CatalogKind.SERIES
            const isSelected =
              selected?.case === 'movie' && selected.tmdbId === result.tmdbId
            return (
              <li key={`${result.kind}-${result.tmdbId}`}>
                <button
                  type="button"
                  className={OPTION_CLASS}
                  aria-pressed={isSeries ? undefined : isSelected}
                  onClick={() =>
                    isSeries
                      ? onOpenSeries(result)
                      : onSelect({
                          case: 'movie',
                          tmdbId: result.tmdbId,
                          title: result.title,
                          releaseYear: result.releaseYear,
                        })
                  }
                >
                  <Badge variant={isSeries ? 'outline' : 'secondary'}>
                    {isSeries ? 'Series' : 'Movie'}
                  </Badge>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">
                      {result.title}
                      {result.releaseYear ? ` (${result.releaseYear})` : ''}
                    </span>
                    {result.overview ? (
                      <span className="line-clamp-1 text-xs text-muted-foreground">
                        {result.overview}
                      </span>
                    ) : null}
                  </span>
                  {isSeries ? (
                    <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                  ) : null}
                </button>
              </li>
            )
          })}
        </OptionList>
      )}
    </div>
  )
}

interface SeasonsStepProps {
  series: CatalogSearchResult
  onBack: () => void
  onOpenSeason: (seasonNumber: number) => void
}

export function SeasonsStep({
  series,
  onBack,
  onOpenSeason,
}: SeasonsStepProps) {
  const details = useQuery(CinemaService.method.getCatalogSeries, {
    tmdbSeriesId: series.tmdbId,
  })

  return (
    <div className="flex flex-col gap-3">
      <BackButton label="Search results" onClick={onBack} />
      <h3 className="font-medium">{series.title}</h3>
      {details.isPending ? (
        <ListSkeleton />
      ) : details.error ? (
        <StatusAlert
          variant="destructive"
          description={catalogErrorMessage(
            details.error,
            'Could not load the seasons.',
          )}
        />
      ) : (
        <OptionList>
          {details.data.seasons.map((season) => (
            <li key={season.seasonNumber}>
              <button
                type="button"
                className={OPTION_CLASS}
                onClick={() => onOpenSeason(season.seasonNumber)}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">
                    {seasonName(season.seasonNumber, season.name)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {season.episodeCount === 1
                      ? '1 episode'
                      : `${season.episodeCount} episodes`}
                    {season.airDate ? `, ${season.airDate.slice(0, 4)}` : ''}
                  </span>
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </OptionList>
      )}
    </div>
  )
}

interface EpisodesStepProps {
  series: CatalogSearchResult
  seasonNumber: number
  selected: MatchTarget | null
  onBack: () => void
  onSelect: (target: MatchTarget) => void
}

export function EpisodesStep({
  series,
  seasonNumber,
  selected,
  onBack,
  onSelect,
}: EpisodesStepProps) {
  const season = useQuery(CinemaService.method.getCatalogSeason, {
    tmdbSeriesId: series.tmdbId,
    seasonNumber,
  })

  return (
    <div className="flex flex-col gap-3">
      <BackButton label="Seasons" onClick={onBack} />
      <h3 className="font-medium">
        {series.title}, {seasonName(seasonNumber, '')}
      </h3>
      {season.isPending ? (
        <ListSkeleton />
      ) : season.error ? (
        <StatusAlert
          variant="destructive"
          description={catalogErrorMessage(
            season.error,
            'Could not load the episodes.',
          )}
        />
      ) : (
        <OptionList>
          {season.data.episodes.map((episode) => {
            const isSelected =
              selected?.case === 'episode' &&
              selected.tmdbSeriesId === series.tmdbId &&
              selected.seasonNumber === seasonNumber &&
              selected.episodeNumber === episode.episodeNumber
            return (
              <li key={episode.episodeNumber}>
                <button
                  type="button"
                  className={OPTION_CLASS}
                  aria-pressed={isSelected}
                  onClick={() =>
                    onSelect({
                      case: 'episode',
                      tmdbSeriesId: series.tmdbId,
                      seriesTitle: series.title,
                      seasonNumber,
                      episodeNumber: episode.episodeNumber,
                      episodeTitle: episode.title,
                    })
                  }
                >
                  <span className="w-6 shrink-0 text-right text-muted-foreground tabular-nums">
                    {episode.episodeNumber}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">
                      {episode.title || `Episode ${episode.episodeNumber}`}
                    </span>
                    {episode.airDate ? (
                      <span className="text-xs text-muted-foreground">
                        {episode.airDate}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            )
          })}
        </OptionList>
      )}
    </div>
  )
}
