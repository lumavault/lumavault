import type * as React from 'react'
import type {
  CatalogSeasonSummary,
  Series,
  TitleState,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  RequestStatus,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  seasonNumbersOf,
  SeriesRequestAction,
  SeriesSeasons,
} from '#/components/series/series-seasons'
import { stepLabel } from '#/components/sources/my-requests'
import { TitleAudioLine } from '#/components/sources/title-audio-line'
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
import { nextEpisode, sortedSeasons } from '#/lib/series'

// A library series page. summaries are every season TMDB lists, so seasons with no stored
// episodes show too. Without a playable episode the header offers the first missing one.
// extraAction renders at the end of the button row, for actions other features add.
export function SeriesDetails({
  series,
  state,
  summaries = [],
  details,
  extraAction,
}: {
  series: Series
  state: TitleState
  summaries?: CatalogSeasonSummary[]
  details: TitleCredits
  extraAction?: React.ReactNode
}) {
  const seasons = sortedSeasons(series)
  const next = nextEpisode(series)
  const defaultSeason =
    next?.episode.seasonNumber ?? seasonNumbersOf(seasons, summaries)[0]
  const playable = seasons.some((season) =>
    season.episodes.some((episode) => episode.available),
  )
  const episodes = series.totalEpisodeCount
  const nextCode = next
    ? episodeCode(next.episode.seasonNumber, next.episode.episodeNumber)
    : ''
  const nextTarget =
    playable && next && !next.episode.available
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

  const nextAction = !playable ? (
    <SeriesRequestAction
      tmdbSeriesId={series.tmdbId}
      stored={seasons}
      seasonNumber={defaultSeason}
      titleState={state}
    />
  ) : next ? (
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
        genres={details.genres}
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
        audio={
          <TitleAudioLine
            kind="series"
            tmdbId={series.tmdbId}
            stored={playable}
          />
        }
      />

      {defaultSeason === undefined ? null : (
        <SeriesSeasons
          tmdbSeriesId={series.tmdbId}
          stored={seasons}
          summaries={summaries}
          defaultSeason={defaultSeason}
        />
      )}

      <CastAndCrew cast={details.cast} crew={details.crew} />
      <SimilarTitles titles={details.similarTitles} />
    </>
  )
}
