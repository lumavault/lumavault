// Conversions for the title page RPCs between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  CrewRole,
  TitleState,
  type CastMemberSchema,
  type CatalogSearchResultSchema,
  type CrewMemberSchema,
  type EpisodeSchema,
  type GetTitleRequest,
  type GetTitleResponseSchema,
  type PersonSchema,
  type SeasonSchema,
  type SeriesSchema,
  type TrailerSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { TitleCredit } from '#/data/cinema/credit/types.js'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import type { CatalogEpisode } from '#/data/cinema/episode/types.js'
import type { GenreRow } from '#/data/cinema/genre/types.js'
import type { PersonSummary } from '#/data/cinema/person/types.js'
import type { CatalogSeriesSummary } from '#/data/cinema/series/types.js'
import type { SimilarTitleWithArt } from '#/data/cinema/similar-title/types.js'
import type { TitleKind } from '#/data/cinema/title.js'
import type { StoredTrailer } from '#/db/schemas/cinema.js'
import type { TmdbPerson } from '#/lib/tmdb/index.js'
import {
  parseInput,
  requiredUuidSchema,
  tmdbTitleRefSchema,
} from '#/lib/validation.js'
import type { OutsideTitle } from '#/services/cinema-titles/index.js'
import { z } from 'zod'

import type { CatalogImageUrlSigner } from './catalog-images.js'
import {
  catalogKindToWire,
  catalogSearchResultToWire,
  catalogSeasonSummariesToWire,
  episodeToWire,
  genreToWire,
  seriesBaseFields,
  type ArtUrlSigner,
} from './convert.js'

function groupSeasons(
  episodes: CatalogEpisode[],
  artUrl: ArtUrlSigner,
  states: Map<string, TitleState> | undefined,
  autoQueued: Set<string> | undefined,
): MessageInitShape<typeof SeasonSchema>[] {
  const seasons: {
    seasonNumber: number
    episodes: MessageInitShape<typeof EpisodeSchema>[]
  }[] = []
  for (const ep of episodes) {
    const wire = {
      ...episodeToWire(ep, artUrl),
      state: states?.get(ep.id) ?? TitleState.UNSPECIFIED,
      autoQueued: autoQueued?.has(ep.id) ?? false,
    }
    const last = seasons[seasons.length - 1]
    if (last && last.seasonNumber === ep.seasonNumber) {
      last.episodes.push(wire)
    } else {
      seasons.push({ seasonNumber: ep.seasonNumber, episodes: [wire] })
    }
  }
  return seasons
}

/**
 * A series with its episodes, file or not, grouped into ascending seasons. Each episode carries
 * its state when states has it, and is marked auto-queued when autoQueued has its ID.
 */
export function seriesToWire(
  series: CatalogSeriesSummary,
  episodes: CatalogEpisode[],
  artUrl: ArtUrlSigner,
  states?: Map<string, TitleState>,
  autoQueued?: Set<string>,
): MessageInitShape<typeof SeriesSchema> {
  return {
    ...seriesBaseFields(series, artUrl),
    seasons: groupSeasons(episodes, artUrl, states, autoQueued),
  }
}

/** The title a GetTitle request names: a library ID or a TMDB ID, with its kind. */
export type TitleLookup =
  | { kind: TitleKind; by: 'id'; id: string }
  | { kind: TitleKind; by: 'tmdb'; tmdbId: number }

const getTitleRequestSchema = z.discriminatedUnion(
  'case',
  [
    z.object({
      case: z.literal('library'),
      value: z.object({
        target: z.discriminatedUnion(
          'case',
          [
            z.object({
              case: z.literal('movieId'),
              value: requiredUuidSchema('movie_id'),
            }),
            z.object({
              case: z.literal('seriesId'),
              value: requiredUuidSchema('series_id'),
            }),
          ],
          { error: 'library movie_id or series_id is required' },
        ),
      }),
    }),
    z.object({
      case: z.literal('tmdb'),
      value: tmdbTitleRefSchema('tmdb'),
    }),
  ],
  { error: 'title library or tmdb is required' },
)

/** Validates a GetTitle request into the title it names. */
export function titleLookupFromWire(req: GetTitleRequest): TitleLookup {
  const title = parseInput(getTitleRequestSchema, req.title)
  if (title.case === 'tmdb') {
    return { ...title.value, by: 'tmdb' }
  }
  const { target } = title.value
  return target.case === 'movieId'
    ? { kind: 'movie', by: 'id', id: target.value }
    : { kind: 'series', by: 'id', id: target.value }
}

/**
 * The state of a movie or episode from whether it has a file and the newest job the viewer
 * asked for. Only a queued or downloading job counts as requested.
 */
export function titleStateOf(
  playable: boolean,
  job: DownloadJobRow | undefined,
): TitleState {
  if (playable) {
    return TitleState.PLAYABLE
  }
  if (job?.status === 'queued' || job?.status === 'downloading') {
    return TitleState.REQUESTED
  }
  return TitleState.EVICTED
}

/** A series' state: playable when any episode is, otherwise the state of its first episode. */
export function seriesStateOf(
  episodes: CatalogEpisode[],
  states: Map<string, TitleState>,
): TitleState {
  if (episodes.some((ep) => ep.addedAt !== null)) {
    return TitleState.PLAYABLE
  }
  const first = episodes[0]
  return (first && states.get(first.id)) ?? TitleState.EVICTED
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

export const CREW_ROLE_TO_WIRE: Record<TitleCrewCredit['role'], CrewRole> = {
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

/** A title's details as the GetMovie, GetSeries and GetTitle response fields. */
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

// A person on a title outside the library is not stored, so they have no ID and their photo goes
// through the image proxy.
function outsidePersonToWire(
  person: TmdbPerson,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof PersonSchema> {
  return {
    id: '',
    name: person.name,
    photoUrl: imageUrl('photo', person.profilePath),
  }
}

/** A title outside the library as a GetTitle response, Not in library or Couldn't check. */
export function outsideTitleToWire(
  title: OutsideTitle,
  imageUrl: CatalogImageUrlSigner,
): MessageInitShape<typeof GetTitleResponseSchema> {
  const { basics } = title
  return {
    kind: catalogKindToWire(title.kind),
    tmdbId: title.tmdbId,
    state: title.checked ? TitleState.NOT_IN_LIBRARY : TitleState.COULDNT_CHECK,
    title: {
      case: 'outsideTitle',
      value: {
        title: basics.title,
        overview: basics.overview,
        releaseYear: basics.year ?? 0,
        posterUrl: imageUrl('poster', basics.posterPath),
        backdropUrl: imageUrl('backdrop', basics.backdropPath),
        ageRating: title.ageRating ?? '',
        score: title.score ?? undefined,
      },
    },
    genres: title.genres.map((g) => ({ id: g.id ?? '', name: g.name })),
    cast: title.cast.map((c) => ({
      person: outsidePersonToWire(c, imageUrl),
      character: c.character,
    })),
    crew: title.crew.map((p) => ({
      person: outsidePersonToWire(p, imageUrl),
      role: title.kind === 'movie' ? CrewRole.DIRECTOR : CrewRole.CREATOR,
    })),
    trailers: title.trailers.map((t) => ({ youtubeKey: t.key, name: t.name })),
    similarTitles: title.similar.map((s) =>
      catalogSearchResultToWire(s, s.libraryId, imageUrl),
    ),
    seasons: catalogSeasonSummariesToWire(title.seasons),
  }
}
