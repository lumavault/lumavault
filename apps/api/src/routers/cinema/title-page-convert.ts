// Conversions for the title page RPCs between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CrewRole,
  type CastMemberSchema,
  type CrewMemberSchema,
  type EpisodeSchema,
  type PersonSchema,
  type SeasonSchema,
  type SeriesSchema,
  type TrailerSchema,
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

/** A stored person with the object ID of their copied photo, if any. */
export interface TitlePerson {
  id: string
  name: string
  photoObjectId: string | null
}

/** A cast credit on a title, in billing order. */
export interface TitleCastCredit {
  person: TitlePerson
  character: string | null
}

/** A crew credit on a title: a movie's director or a series' creator. */
export interface TitleCrewCredit {
  person: TitlePerson
  role: 'director' | 'creator'
}

/** A stored YouTube trailer or teaser. */
export interface TitleTrailer {
  youtubeKey: string
  name: string
}

const CREW_ROLE_TO_WIRE: Record<TitleCrewCredit['role'], CrewRole> = {
  director: CrewRole.DIRECTOR,
  creator: CrewRole.CREATOR,
}

/** A person as a CinemaService Person message, with a signed photo link. */
export function personToWire(
  person: TitlePerson,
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
  trailer: TitleTrailer,
): MessageInitShape<typeof TrailerSchema> {
  return { youtubeKey: trailer.youtubeKey, name: trailer.name }
}
