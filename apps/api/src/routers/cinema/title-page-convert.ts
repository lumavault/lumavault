// Conversions for the title page RPCs between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CrewRole,
  type CastMemberSchema,
  type CatalogSearchResultSchema,
  type CrewMemberSchema,
  type EpisodeSchema,
  type PersonSchema,
  type SeasonSchema,
  type SeriesSchema,
  type TrailerSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { TitleCredit } from '#/data/cinema/credit/types.js'
import type { CatalogEpisode } from '#/data/cinema/episode/types.js'
import type { GenreRow } from '#/data/cinema/genre/types.js'
import type { PersonSummary } from '#/data/cinema/person/types.js'
import type { CatalogSeriesSummary } from '#/data/cinema/series/types.js'
import type { SimilarTitleWithArt } from '#/data/cinema/similar-title/types.js'
import type { StoredTrailer } from '#/db/schemas/cinema.js'

import type { CatalogImageUrlSigner } from './catalog-images.js'
import {
  catalogSearchResultToWire,
  episodeToWire,
  genreToWire,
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

/** A cast credit on a title, in billing order. */
export interface TitleCastCredit {
  person: PersonSummary
  character: string | null
}

/** A crew credit on a title: a movie's director or a series' creator. */
export interface TitleCrewCredit {
  person: PersonSummary
  role: 'director' | 'creator'
}

const CREW_ROLE_TO_WIRE: Record<TitleCrewCredit['role'], CrewRole> = {
  director: CrewRole.DIRECTOR,
  creator: CrewRole.CREATOR,
}

/** A person as a CinemaService Person message, with a signed photo link. */
export function personToWire(
  person: PersonSummary,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof PersonSchema> {
  return {
    id: person.id,
    name: person.name,
    photoUrl: artUrl(person.photoObjectId),
  }
}

export function castMemberToWire(
  credit: TitleCastCredit,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof CastMemberSchema> {
  return {
    person: personToWire(credit.person, artUrl),
    character: credit.character ?? '',
  }
}

export function crewMemberToWire(
  credit: TitleCrewCredit,
  artUrl: ArtUrlSigner,
): MessageInitShape<typeof CrewMemberSchema> {
  return {
    person: personToWire(credit.person, artUrl),
    role: CREW_ROLE_TO_WIRE[credit.role],
  }
}

export function trailerToWire(
  trailer: StoredTrailer,
): MessageInitShape<typeof TrailerSchema> {
  return { youtubeKey: trailer.youtubeKey, name: trailer.name }
}

/** Everything stored about a title that its page shows besides the title itself. */
export interface TitleDetails {
  genres: Pick<GenreRow, 'id' | 'name'>[]
  credits: TitleCredit[]
  trailers: StoredTrailer[]
  similar: SimilarTitleWithArt[]
}

/**
 * A similar title as a CatalogSearchResult. A library title shows its stored art as signed
 * LumaVault links; a title outside the library goes through the image proxy.
 */
export function similarTitleToWire(
  similar: SimilarTitleWithArt,
  artUrl: ArtUrlSigner,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof CatalogSearchResultSchema> {
  const wire = catalogSearchResultToWire(
    { ...similar, releaseYear: similar.year },
    similar.libraryId ?? undefined,
    imageUrl,
  )
  if (similar.libraryId === null) {
    return wire
  }
  return {
    ...wire,
    posterUrl: artUrl(similar.posterObjectId),
    backdropUrl: artUrl(similar.backdropObjectId),
  }
}

/** A title's details as the GetMovie and GetSeries response fields. */
export function titleDetailsToWire(
  details: TitleDetails,
  artUrl: ArtUrlSigner,
  imageUrl: CatalogImageUrlSigner,
) {
  const cast: MessageInitShape<typeof CastMemberSchema>[] = []
  const crew: MessageInitShape<typeof CrewMemberSchema>[] = []
  for (const credit of details.credits) {
    if (credit.role === 'cast') {
      cast.push(castMemberToWire(credit, artUrl))
    } else {
      crew.push(crewMemberToWire({ ...credit, role: credit.role }, artUrl))
    }
  }
  return {
    genres: details.genres.map(genreToWire),
    cast,
    crew,
    trailers: details.trailers.map(trailerToWire),
    similarTitles: details.similar.map((s) =>
      similarTitleToWire(s, artUrl, imageUrl),
    ),
  }
}
