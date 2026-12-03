import * as React from 'react'
import type { CatalogEpisodeSummary } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  RequestStatus,
  type CatalogSeason,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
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
import { useNavigate } from '@tanstack/react-router'
import { EpisodeArt, EpisodeRowFrame } from '#/components/series/episode-list'
import { RequestControl } from '#/components/sources/request-control'
import {
  episodeTarget,
  useRefreshWhenReady,
  useRequestStatuses,
  useRequestTitle,
  type RequestStatuses,
} from '#/components/sources/use-request-status'
import { seasonLabel, seasonOrder } from '#/lib/series'

const SECTION_CLASS =
  'flex max-w-5xl flex-col gap-2 px-4 pb-16 sm:px-8 lg:px-12'

function CatalogEpisodeRow({
  tmdbSeriesId,
  seasonNumber,
  episode,
  statuses,
}: {
  tmdbSeriesId: number
  seasonNumber: number
  episode: CatalogEpisodeSummary
  statuses: RequestStatuses
}) {
  const { request, playNow, isPending } = useRequestTitle()
  const navigate = useNavigate()
  const { episodeNumber } = episode
  const target = episodeTarget(tmdbSeriesId, seasonNumber, episodeNumber)
  const requestTarget = {
    case: 'episode' as const,
    value: { tmdbSeriesId, seasonNumber, episodeNumber },
  }

  return (
    <EpisodeRowFrame
      episodeNumber={episode.episodeNumber}
      title={episode.title}
      overview={episode.overview}
      runtimeMinutes={episode.runtimeMinutes}
      art={<EpisodeArt title={episode.title} src={episode.stillUrl} />}
      trailing={
        <div className="shrink-0 self-center">
          <RequestControl
            size="sm"
            status={statuses.statusOf(target)}
            disabled={isPending}
            label={`episode ${episodeNumber}`}
            onRequest={() => request(requestTarget)}
            onPlayNow={() =>
              playNow(
                requestTarget,
                () =>
                  void navigate({
                    to: '/discover/watch/episode/$tmdbSeriesId/$seasonNumber/$episodeNumber',
                    params: {
                      tmdbSeriesId: String(tmdbSeriesId),
                      seasonNumber: String(seasonNumber),
                      episodeNumber: String(episodeNumber),
                    },
                  }),
              )
            }
          />
        </div>
      }
    />
  )
}

function SeasonRequest({
  tmdbSeriesId,
  season,
  statuses,
}: {
  tmdbSeriesId: number
  season: CatalogSeason
  statuses: RequestStatuses
}) {
  const { request, isPending } = useRequestTitle()
  const seasonNumber = season.summary?.seasonNumber ?? 0
  const episodeStatuses = season.episodes.map((episode) =>
    statuses.statusOf(
      episodeTarget(tmdbSeriesId, seasonNumber, episode.episodeNumber),
    ),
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
          disabled={isPending}
          label={seasonLabel(seasonNumber)}
          onRequest={() =>
            request({ case: 'season', value: { tmdbSeriesId, seasonNumber } })
          }
        />
      ) : null}
      {started ? (
        <span
          data-testid="season-ready-count"
          className="text-sm font-medium text-foreground/75"
        >
          {ready} of {season.episodes.length} Ready
        </span>
      ) : null}
    </>
  )
}

function SeasonPicker({
  seasons,
  season,
  onSeasonChange,
}: {
  seasons: CatalogSeason[]
  season: CatalogSeason
  onSeasonChange: (seasonNumber: number) => void
}) {
  const seasonNumber = season.summary?.seasonNumber ?? 0
  if (seasons.length < 2) {
    return <h2 className="text-row">{seasonLabel(seasonNumber)}</h2>
  }
  const items = Object.fromEntries(
    seasons.map((candidate) => {
      const number = candidate.summary?.seasonNumber ?? 0
      return [String(number), seasonLabel(number)]
    }),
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
          {Object.entries(items).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

// Seasons and episodes of a series that is not in the library, each one requestable.
export function CatalogSeasons({ tmdbSeriesId }: { tmdbSeriesId: number }) {
  const query = useQuery(CinemaSourcesService.method.listCatalogSeasons, {
    tmdbSeriesId,
  })
  const seasons = [...(query.data?.seasons ?? [])].sort(
    (a, b) =>
      seasonOrder(a.summary?.seasonNumber ?? 0) -
      seasonOrder(b.summary?.seasonNumber ?? 0),
  )
  const [chosen, setChosen] = React.useState<number>()
  const season =
    seasons.find((candidate) => candidate.summary?.seasonNumber === chosen) ??
    seasons[0]
  const seasonNumber = season?.summary?.seasonNumber ?? 0
  const statuses = useRequestStatuses(
    (season?.episodes ?? []).map((episode) =>
      episodeTarget(tmdbSeriesId, seasonNumber, episode.episodeNumber),
    ),
  )
  useRefreshWhenReady(statuses.anyReady)

  if (query.isPending) {
    return (
      <section aria-label="Seasons" aria-busy className={SECTION_CLASS}>
        <Skeleton className="h-10 w-44" />
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-16" />
        ))}
      </section>
    )
  }
  if (query.isError) {
    return (
      <section aria-label="Seasons" className={SECTION_CLASS}>
        <p>Couldn't load the episodes.</p>
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => void query.refetch()}
        >
          Try again
        </Button>
      </section>
    )
  }
  if (!season) {
    return null
  }
  return (
    <section aria-label="Seasons" className={SECTION_CLASS}>
      <div className="flex flex-wrap items-center gap-3">
        <SeasonPicker
          seasons={seasons}
          season={season}
          onSeasonChange={setChosen}
        />
        <SeasonRequest
          tmdbSeriesId={tmdbSeriesId}
          season={season}
          statuses={statuses}
        />
      </div>
      <ol aria-label="Episodes" className="flex flex-col">
        {season.episodes.map((episode) => (
          <CatalogEpisodeRow
            key={episode.episodeNumber}
            tmdbSeriesId={tmdbSeriesId}
            seasonNumber={seasonNumber}
            episode={episode}
            statuses={statuses}
          />
        ))}
      </ol>
    </section>
  )
}
