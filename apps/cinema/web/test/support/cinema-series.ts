import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  EpisodeSchema,
  SeriesSchema,
  type Episode,
  type Series,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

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
