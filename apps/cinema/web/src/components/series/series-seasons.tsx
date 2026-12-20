import * as React from 'react'
import {
  CinemaService,
  TitleState,
  type CatalogSeasonSummary,
  type Episode,
  type Season,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { RequestStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useQuery } from '@lumavault/ui/rpc'
import { EpisodeList } from '#/components/series/episode-list'
import { EpisodeRequest } from '#/components/sources/episode-request'
import { RequestControl } from '#/components/sources/request-control'
import {
  episodeTarget,
  useRefreshWhenReady,
  useRequestStatuses,
  useRequestTitle,
  type RequestStatuses,
} from '#/components/sources/use-request-status'
import { useEpisodesRequestable } from '#/components/sources/use-requestable'
import { NotAvailableLabel } from '#/components/title/not-available'
import { OutsideSeriesActions } from '#/components/title/title-actions'
import { RetryButton } from '#/components/title/title-buttons'
import { episodeCode } from '#/lib/format'
import { seasonLabel, seasonOrder } from '#/lib/series'

// Every season of a series: the stored ones and the ones TMDB lists, specials last.
export function seasonNumbersOf(
  stored: Season[],
  summaries: CatalogSeasonSummary[],
): number[] {
  const numbers = new Set([
    ...stored.map((season) => season.seasonNumber),
    ...summaries.map((summary) => summary.seasonNumber),
  ])
  return [...numbers].sort((a, b) => seasonOrder(a) - seasonOrder(b))
}

// One season's stored and missing episodes. The stored ones show while the season read loads, and
// stay when TMDB cannot be reached, in which case unchecked is true.
function useTitleSeason(
  tmdbSeriesId: number,
  seasonNumber: number | undefined,
  stored: Episode[],
) {
  const query = useQuery(
    CinemaService.method.getTitleSeason,
    { tmdbSeriesId, seasonNumber },
    { enabled: seasonNumber !== undefined },
  )
  const episodes = query.data
    ? [...query.data.episodes].sort((a, b) => a.episodeNumber - b.episodeNumber)
    : stored
  const unplayable = episodes.filter((episode) => !episode.available)
  return {
    episodes,
    unplayable,
    loading: query.isPending && stored.length === 0,
    unchecked: query.isError || query.data?.checked === false,
  }
}

function storedEpisodes(
  stored: Season[],
  seasonNumber: number | undefined,
): Episode[] {
  return (
    stored.find((season) => season.seasonNumber === seasonNumber)?.episodes ??
    []
  )
}

// Requests a whole season, beside its count of episodes Ready once any was requested.
// episodeNumbers are the season's episodes that can be requested; disabled keeps the button
// from asking when none of them can be provided.
export function SeasonRequest({
  tmdbSeriesId,
  seasonNumber,
  episodeNumbers,
  statuses,
  disabled = false,
}: {
  tmdbSeriesId: number
  seasonNumber: number
  episodeNumbers: number[]
  statuses: RequestStatuses
  disabled?: boolean
}) {
  const { request, isPending } = useRequestTitle()
  const episodeStatuses = episodeNumbers.map((episodeNumber) =>
    statuses.statusOf(episodeTarget(tmdbSeriesId, seasonNumber, episodeNumber)),
  )
  const loaded = episodeStatuses.every((status) => status !== undefined)
  const ready = episodeStatuses.filter(
    (status) => status === RequestStatus.READY,
  ).length
  const requestable = episodeStatuses.some(
    (status) =>
      status === RequestStatus.NOT_REQUESTED ||
      status === RequestStatus.UNAVAILABLE,
  )
  const started = episodeStatuses.some(
    (status) => status !== undefined && status !== RequestStatus.NOT_REQUESTED,
  )

  return (
    <>
      {loaded && requestable ? (
        <RequestControl
          size="sm"
          status={RequestStatus.NOT_REQUESTED}
          disabled={isPending || disabled}
          label={seasonLabel(seasonNumber)}
          onRequest={(audio) =>
            request(
              { case: 'season', value: { tmdbSeriesId, seasonNumber } },
              audio,
            )
          }
        />
      ) : null}
      {started ? (
        <span
          data-testid="season-ready-count"
          className="text-sm font-medium text-foreground/75"
        >
          {ready} of {episodeNumbers.length} Ready
        </span>
      ) : null}
    </>
  )
}

function SeasonPicker({
  seasonNumbers,
  seasonNumber,
  onSeasonChange,
}: {
  seasonNumbers: number[]
  seasonNumber: number
  onSeasonChange: (seasonNumber: number) => void
}) {
  if (seasonNumbers.length < 2) {
    return <h2 className="text-row">{seasonLabel(seasonNumber)}</h2>
  }
  const items = Object.fromEntries(
    seasonNumbers.map((number) => [String(number), seasonLabel(number)]),
  )
  return (
    <Select
      items={items}
      value={String(seasonNumber)}
      onValueChange={(value) => onSeasonChange(Number(value))}
    >
      <SelectTrigger aria-label="Season" className="h-10 w-44 text-sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {seasonNumbers.map((number) => (
            <SelectItem key={number} value={String(number)}>
              {seasonLabel(number)}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function CheckNote({ children }: { children: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p role="status" className="text-sm font-medium text-muted-foreground">
        {children}
      </p>
      <RetryButton />
    </div>
  )
}

// The season list of a series page, in the library or not. Opening a season loads its missing
// episodes and checks which of its unplayable episodes a source can provide.
export function SeriesSeasons({
  tmdbSeriesId,
  stored,
  summaries,
  defaultSeason,
}: {
  tmdbSeriesId: number
  stored: Season[]
  summaries: CatalogSeasonSummary[]
  defaultSeason: number
}) {
  const seasonNumbers = seasonNumbersOf(stored, summaries)
  const [chosen, setChosen] = React.useState(defaultSeason)
  const seasonNumber = seasonNumbers.includes(chosen)
    ? chosen
    : (seasonNumbers[0] ?? defaultSeason)
  const season = useTitleSeason(
    tmdbSeriesId,
    seasonNumber,
    storedEpisodes(stored, seasonNumber),
  )
  const unplayableNumbers = season.unplayable.map(
    (episode) => episode.episodeNumber,
  )
  const checks = useEpisodesRequestable(
    tmdbSeriesId,
    seasonNumber,
    unplayableNumbers,
  )
  const statuses = useRequestStatuses(
    unplayableNumbers.map((episodeNumber) =>
      episodeTarget(tmdbSeriesId, seasonNumber, episodeNumber),
    ),
  )
  useRefreshWhenReady(statuses.anyReady)

  if (seasonNumbers.length === 0) {
    return null
  }
  const checkValues = [...checks.values()]
  return (
    <section
      aria-label="Seasons"
      aria-busy={season.loading || undefined}
      className="flex max-w-5xl flex-col gap-2 px-4 pb-16 sm:px-8 lg:px-12"
    >
      <div className="flex flex-wrap items-center gap-3">
        <SeasonPicker
          seasonNumbers={seasonNumbers}
          seasonNumber={seasonNumber}
          onSeasonChange={setChosen}
        />
        {unplayableNumbers.length > 0 ? (
          <SeasonRequest
            tmdbSeriesId={tmdbSeriesId}
            seasonNumber={seasonNumber}
            episodeNumbers={unplayableNumbers}
            statuses={statuses}
            disabled={!checkValues.includes('yes')}
          />
        ) : null}
      </div>
      {season.unchecked ? (
        <CheckNote>
          Couldn't load the episodes missing from the library.
        </CheckNote>
      ) : checkValues.includes('unknown') ? (
        <CheckNote>Couldn't check if some episodes can be requested.</CheckNote>
      ) : null}
      {season.loading ? (
        Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-16" />
        ))
      ) : (
        <EpisodeList
          episodes={season.episodes}
          tmdbSeriesId={tmdbSeriesId}
          statuses={statuses}
          checks={checks}
        />
      )}
    </section>
  )
}

// The series header action when no episode is playable: the request actions of the first episode
// of the opening season that a source may provide, or Not available once every checked episode
// came back unavailable. titleState, the title call's state, shows until the season loads.
export function SeriesRequestAction({
  tmdbSeriesId,
  stored,
  seasonNumber,
  titleState,
}: {
  tmdbSeriesId: number
  stored: Season[]
  seasonNumber: number | undefined
  titleState: TitleState
}) {
  const season = useTitleSeason(
    tmdbSeriesId,
    seasonNumber,
    storedEpisodes(stored, seasonNumber),
  )
  const checks = useEpisodesRequestable(
    tmdbSeriesId,
    seasonNumber ?? 0,
    season.unplayable.map((episode) => episode.episodeNumber),
  )
  const first = season.unplayable.find(
    (episode) => checks.get(episode.episodeNumber) !== 'no',
  )
  const statuses = useRequestStatuses(
    first
      ? [episodeTarget(tmdbSeriesId, first.seasonNumber, first.episodeNumber)]
      : [],
  )
  useRefreshWhenReady(statuses.anyReady)

  if (seasonNumber === undefined || season.loading) {
    return <OutsideSeriesActions state={titleState} />
  }
  if (!first) {
    if (season.unplayable.length > 0) {
      return <NotAvailableLabel className="text-base" />
    }
    // The outside series note; a library series with nothing to offer here shows no note.
    return stored.length > 0 ? null : (
      <OutsideSeriesActions
        state={season.unchecked ? TitleState.COULDNT_CHECK : titleState}
      />
    )
  }
  const requestable = checks.get(first.episodeNumber) ?? 'checking'
  return (
    <>
      <span className="text-base font-medium text-muted-foreground">
        {episodeCode(first.seasonNumber, first.episodeNumber)}
      </span>
      <EpisodeRequest
        size="lg"
        label={episodeCode(first.seasonNumber, first.episodeNumber)}
        tmdbSeriesId={tmdbSeriesId}
        seasonNumber={first.seasonNumber}
        episodeNumber={first.episodeNumber}
        statuses={statuses}
        titleState={first.state}
        inLibrary={first.id !== ''}
        requestable={requestable}
      />
      {requestable === 'unknown' ? <RetryButton /> : null}
    </>
  )
}
