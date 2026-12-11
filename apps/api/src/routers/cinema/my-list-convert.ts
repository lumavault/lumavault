// Conversions for the My List RPCs between CinemaService wire types and the API's own values.
import type { MessageInitShape } from '@bufbuild/protobuf'
import type {
  GetMyListIdsResponseSchema,
  TitleRef,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { parseInput, requiredUuidSchema } from '#/lib/validation.js'
import { z } from 'zod'

/** A library movie or series named by its ID. */
export interface TitleTarget {
  kind: 'movie' | 'series'
  id: string
}

const titleRefSchema = z.discriminatedUnion(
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
  { error: 'title movie_id or series_id is required' },
)

/** Validates a TitleRef from a request into a movie or series target. */
export function titleRefFromWire(ref: TitleRef | undefined): TitleTarget {
  const target = parseInput(titleRefSchema, ref?.target)
  return target.case === 'movieId'
    ? { kind: 'movie', id: target.value }
    : { kind: 'series', id: target.value }
}

/** The caller's saved titles split into movie and series IDs. */
export function myListIdsToWire(
  titles: TitleTarget[],
): MessageInitShape<typeof GetMyListIdsResponseSchema> {
  return {
    movieIds: titles.filter((t) => t.kind === 'movie').map((t) => t.id),
    seriesIds: titles.filter((t) => t.kind === 'series').map((t) => t.id),
  }
}
