import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  CatalogItemSchema,
  ContinueWatchingItemSchema,
  EpisodeSchema,
  GetHomeResponseSchema,
  MovieSchema,
  SeriesSchema,
  SeriesSummarySchema,
  WatchProgressSchema,
  type CatalogItem,
  type ContinueWatchingItem,
  type Episode,
  type GetHomeResponse,
  type Movie,
  type Series,
  type SeriesSummary,
  type WatchProgress,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

export function makeMovie(
  init: MessageInitShape<typeof MovieSchema> & { id: string; title: string },
): Movie {
  return create(MovieSchema, {
    overview: `${init.title} overview.`,
    releaseYear: 2016,
    runtimeMinutes: 116,
    posterUrl: `https://art.test/${init.id}/poster`,
    backdropUrl: `https://art.test/${init.id}/backdrop`,
    available: true,
    ...init,
  })
}

export function makeSeries(
  init: MessageInitShape<typeof SeriesSummarySchema> & {
    id: string
    title: string
  },
): SeriesSummary {
  return create(SeriesSummarySchema, {
    overview: `${init.title} overview.`,
    firstAirYear: 2022,
    totalEpisodeCount: 9,
    posterUrl: `https://art.test/${init.id}/poster`,
    backdropUrl: `https://art.test/${init.id}/backdrop`,
    ...init,
  })
}

export function movieItem(movie: Movie): CatalogItem {
  return create(CatalogItemSchema, { item: { case: 'movie', value: movie } })
}

export function seriesItem(series: SeriesSummary): CatalogItem {
  return create(CatalogItemSchema, { item: { case: 'series', value: series } })
}

function halfWatched() {
  return create(WatchProgressSchema, {
    positionMs: 30_000n,
    durationMs: 60_000n,
  })
}

export function continueMovie(movie: Movie): ContinueWatchingItem {
  return create(ContinueWatchingItemSchema, {
    item: { case: 'movie', value: movie },
    progress: halfWatched(),
  })
}

export function continueEpisode(
  series: SeriesSummary,
  episode: {
    id: string
    season: number
    episode: number
    title: string
    available?: boolean
  },
): ContinueWatchingItem {
  return create(ContinueWatchingItemSchema, {
    item: {
      case: 'episode',
      value: {
        seriesId: series.id,
        seriesTitle: series.title,
        seriesPosterUrl: series.posterUrl,
        seriesBackdropUrl: series.backdropUrl,
        episode: create(EpisodeSchema, {
          id: episode.id,
          seasonNumber: episode.season,
          episodeNumber: episode.episode,
          title: episode.title,
          available: episode.available ?? true,
        }),
      },
    },
    progress: halfWatched(),
  })
}

export function makeHome(
  init: MessageInitShape<typeof GetHomeResponseSchema> = {},
): GetHomeResponse {
  return create(GetHomeResponseSchema, init)
}

export function watched(): WatchProgress {
  return create(WatchProgressSchema, {
    positionMs: 59_000n,
    durationMs: 60_000n,
    finished: true,
    watchCount: 1,
  })
}

export function partWatched(updatedAtSeconds = 1_700_000_000n): WatchProgress {
  return create(WatchProgressSchema, {
    positionMs: 30_000n,
    durationMs: 60_000n,
    updatedAt: { seconds: updatedAtSeconds },
  })
}

export function makeEpisode(
  season: number,
  episode: number,
  init: MessageInitShape<typeof EpisodeSchema> = {},
): Episode {
  return create(EpisodeSchema, {
    id: `e-${season}-${episode}`,
    seasonNumber: season,
    episodeNumber: episode,
    title: `Episode ${season}.${episode}`,
    overview: `What happens in ${season}.${episode}.`,
    runtimeMinutes: 52,
    stillUrl: `https://art.test/e-${season}-${episode}/still`,
    available: true,
    ...init,
  })
}

// Builds a series whose seasons hold the given episodes, grouped by season number.
export function makeFullSeries(
  init: { id: string; title: string; tmdbId?: number },
  episodes: Episode[],
): Series {
  const seasons = new Map<number, Episode[]>()
  for (const episode of episodes) {
    seasons.set(episode.seasonNumber, [
      ...(seasons.get(episode.seasonNumber) ?? []),
      episode,
    ])
  }
  return create(SeriesSchema, {
    overview: `${init.title} overview.`,
    firstAirYear: 2022,
    totalEpisodeCount: episodes.length,
    posterUrl: `https://art.test/${init.id}/poster`,
    backdropUrl: `https://art.test/${init.id}/backdrop`,
    seasons: [...seasons].map(([seasonNumber, seasonEpisodes]) => ({
      seasonNumber,
      episodes: seasonEpisodes,
    })),
    ...init,
  })
}
