// Conversions for the title page RPCs between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import type {
  EpisodeSchema,
  SeasonSchema,
  SeriesSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { CatalogEpisode } from '#/data/cinema/episode/types.js'
import type { CatalogSeriesSummary } from '#/data/cinema/series/types.js'

import {
  episodeToWire,
  seriesBaseFields,
  type ArtUrlSigner,
} from './convert.js'

function groupSeasons(
  episodes: CatalogEpisode[],
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof SeasonSchema>[] {
  const seasons: {
    seasonNumber: number
    episodes: MessageInitShape<typeof EpisodeSchema>[]
  }[] = []
  for (const ep of episodes) {
    const last = seasons[seasons.length - 1]
    if (last && last.seasonNumber === ep.seasonNumber) {
      last.episodes.push(episodeToWire(ep, artUrl))
    } else {
      seasons.push({
        seasonNumber: ep.seasonNumber,
        episodes: [episodeToWire(ep, artUrl)],
      })
    }
  }
  return seasons
}

/** A series with its episodes, file or not, grouped into ascending seasons. */
export function seriesToWire(
  series: CatalogSeriesSummary,
  episodes: CatalogEpisode[],
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof SeriesSchema> {
  return {
    ...seriesBaseFields(series, artUrl),
    seasons: groupSeasons(episodes, artUrl),
  }
}
