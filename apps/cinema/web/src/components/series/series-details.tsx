import * as React from 'react'
import type { Series } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  RequestStatus,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumavault/ui/components/ui/select'
import { EpisodeList } from '#/components/series/episode-list'
import { stepLabel } from '#/components/sources/my-requests'
import {
  episodeTarget,
  useRequestStatuses,
} from '#/components/sources/use-request-status'
import {
  CastAndCrew,
  type TitleCredits,
} from '#/components/title/cast-and-crew'
import { NotAvailableLabel } from '#/components/title/not-available'
import { SimilarTitles } from '#/components/title/similar-titles'
import { PlayButton } from '#/components/title/title-buttons'
import { TitleHeader } from '#/components/title/title-header'
import { TrailerButton } from '#/components/title/trailer-button'
import { episodeCode } from '#/lib/format'
import { nextEpisode, seasonLabel, sortedSeasons } from '#/lib/series'

// extraAction renders at the end of the button row, for actions other features add.
export function SeriesDetails({
  series,
  details,
  extraAction,
}: {
  series: Series
  details: TitleCredits
  extraAction?: React.ReactNode
}) {
  const seasons = sortedSeasons(series)
  const next = nextEpisode(series)
  const [seasonNumber, setSeasonNumber] = React.useState(
    next?.episode.seasonNumber ?? seasons[0]?.seasonNumber ?? 1,
  )
  const season =
    seasons.find((candidate) => candidate.seasonNumber === seasonNumber) ??
    seasons[0]
  const seasonItems = Object.fromEntries(
    seasons.map((candidate) => [
      String(candidate.seasonNumber),
      seasonLabel(candidate.seasonNumber),
    ]),
  )
  const episodes = series.totalEpisodeCount
  const nextCode = next
    ? episodeCode(next.episode.seasonNumber, next.episode.episodeNumber)
    : ''
  const nextTarget =
    next && !next.episode.available
      ? episodeTarget(
          series.tmdbId,
          next.episode.seasonNumber,
          next.episode.episodeNumber,
        )
      : undefined
  const nextStatuses = useRequestStatuses(nextTarget ? [nextTarget] : [])
  const nextStatus = nextTarget ? nextStatuses.statusOf(nextTarget) : undefined
  const nextProgress = nextTarget
    ? nextStatuses.progressOf(nextTarget)
    : undefined
  const nextActive =
    nextStatus === RequestStatus.REQUESTED ||
    nextStatus === RequestStatus.PREPARING
  const nextStepText =
    nextProgress && nextProgress.step !== ViewerStep.UNSPECIFIED
      ? stepLabel(nextProgress.step)
      : 'Preparing'

  const nextAction = next ? (
    next.episode.available ? (
      <PlayButton playable={{ case: 'episodeId', value: next.episode.id }}>
        {next.resume ? 'Resume' : 'Play'} {nextCode}
      </PlayButton>
    ) : nextActive ? (
      <span
        data-testid="next-episode-status"
        className="text-base font-medium text-muted-foreground"
      >
        {`${nextCode} · ${nextStepText}`}
      </span>
    ) : (
      // Its episode row below holds the Request button.
      <NotAvailableLabel className="text-base">
        {`${nextCode} not available`}
      </NotAvailableLabel>
    )
  ) : null

  return (
    <>
      <TitleHeader
        title={series.title}
        overview={series.overview}
        meta={[
          series.firstAirYear ? String(series.firstAirYear) : '',
          episodes ? `${episodes} episode${episodes === 1 ? '' : 's'}` : '',
        ].filter(Boolean)}
        ageRating={series.ageRating}
        score={series.score}
        genres={details.genres.map((genre) => genre.name)}
        posterUrl={series.posterUrl}
        backdropUrl={series.backdropUrl}
        backdropFullUrl={series.backdropFullUrl}
        actions={
          <>
            {nextAction}
            <TrailerButton trailers={details.trailers} />
            {extraAction}
          </>
        }
      />

      {season ? (
        <section
          aria-label="Seasons"
          className="flex max-w-5xl flex-col gap-2 px-4 pb-16 sm:px-8 lg:px-12"
        >
          {seasons.length > 1 ? (
            <Select
              items={seasonItems}
              value={String(season.seasonNumber)}
              onValueChange={(value) => setSeasonNumber(Number(value))}
            >
              <SelectTrigger aria-label="Season" className="h-10 w-44 text-sm">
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
          ) : (
            <h2 className="text-row">{seasonLabel(season.seasonNumber)}</h2>
          )}
          <EpisodeList
            episodes={season.episodes}
            tmdbSeriesId={series.tmdbId}
          />
        </section>
      ) : null}

      <CastAndCrew cast={details.cast} crew={details.crew} />
      <SimilarTitles titles={details.similarTitles} />
    </>
  )
}
