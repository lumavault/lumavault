// Conversions for the title list RPCs between CinemaService wire types and the API's own values.
import { createHash } from 'node:crypto'
import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  TitleSort,
  type CrewRole,
  type PersonCreditSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { MISSING_SCORE_SORT } from '#/data/cinema/constants.js'
import type { PersonTitleCredit } from '#/data/cinema/credit/types.js'
import type { TitleListEntry } from '#/data/cinema/get-title-list.js'
import type { TitleCursor, TitleSortKind } from '#/data/cinema/title-sort.js'
import type { PageCursor } from '#/data/sql.js'
import { parseInput, uuidSchema } from '#/lib/validation.js'
import { z } from 'zod'

import { TITLE_LIST_FINGERPRINT_LENGTH } from './constants.js'
import { titleKey } from './home-convert.js'
import { CREW_ROLE_TO_WIRE } from './title-page-convert.js'

/**
 * One person's credits as a PersonCredit per title, keyed by titleKey. A title the person is
 * not credited on has no entry.
 */
export function personCreditsToWire(
  credits: PersonTitleCredit[],
): Map<string, MessageInitShape<typeof PersonCreditSchema>> {
  const byTitle = new Map<
    string,
    { cast: boolean; character: string; crewRoles: CrewRole[] }
  >()
  for (const credit of credits) {
    const key = credit.movieId
      ? titleKey({ kind: 'movie', id: credit.movieId })
      : titleKey({ kind: 'series', id: credit.seriesId! })
    const wire = byTitle.get(key) ?? {
      cast: false,
      character: '',
      crewRoles: [],
    }
    if (credit.role === 'cast') {
      wire.cast = true
      wire.character = credit.character ?? ''
    } else {
      wire.crewRoles.push(CREW_ROLE_TO_WIRE[credit.role])
    }
    byTitle.set(key, wire)
  }
  return byTitle
}

/** The movie and series IDs on a page of the title list, for looking up credits on them. */
export function titleIdsOf(entries: TitleListEntry[]): {
  movieIds: string[]
  seriesIds: string[]
} {
  const ids = { movieIds: [] as string[], seriesIds: [] as string[] }
  for (const entry of entries) {
    if (entry.kind === 'movie') {
      ids.movieIds.push(entry.movie.id)
    } else {
      ids.seriesIds.push(entry.series.id)
    }
  }
  return ids
}

/** Validates that a decoded page cursor carries a UUID ID. */
export function assertUuidCursor(after: PageCursor | undefined): void {
  if (after) {
    parseInput(uuidSchema, after.id, 'page_token is not valid')
  }
}

/** The filters and sort a title list token was issued for. */
export interface TitleListFilters {
  sort: TitleSortKind
  kind: CatalogKind
  query?: string
  genreId?: string
  personId?: string
}

/** The sort a request asks for. Unspecified means recently added. */
export function titleSortFromWire(sort: TitleSort): TitleSortKind {
  switch (sort) {
    case TitleSort.UNSPECIFIED:
    case TitleSort.RECENTLY_ADDED:
      return 'recent'
    case TitleSort.TITLE:
      return 'title'
    case TitleSort.YEAR:
      return 'year'
    case TitleSort.SCORE:
      return 'score'
    default:
      throw new ConnectError('sort is not valid', Code.InvalidArgument)
  }
}

// f fingerprints the filters, g is the search match group (0 for a title match, 1 for a
// person-only match), v is the sort value, t the title key and i the ID. The fingerprint is not
// secret, so each value is bounded to what Postgres accepts and a forged token stays a bad
// request rather than a failed query.
const tokenSchema = z.object({
  f: z.string(),
  g: z.union([z.literal(0), z.literal(1)]),
  v: z.union([z.string(), z.number(), z.null()]),
  t: z.string().refine((key) => !key.includes('\0')),
  i: uuidSchema,
})

const valueSchemas: Record<TitleSortKind, z.ZodType> = {
  // Postgres has no year 0, which the ISO format allows.
  recent: z.iso.datetime().refine((time) => !time.startsWith('0000')),
  title: z.null(),
  year: z.int32(),
  score: z.number().min(MISSING_SCORE_SORT).max(10),
}

// A short hash of the filters, so a token reused with another sort or filter is refused.
function fingerprint(filters: TitleListFilters): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        filters.sort,
        filters.kind,
        filters.query ?? '',
        filters.genreId ?? '',
        filters.personId ?? '',
      ]),
    )
    .digest('base64url')
    .slice(0, TITLE_LIST_FINGERPRINT_LENGTH)
}

export function encodeTitleListToken(
  filters: TitleListFilters,
  cursor: TitleCursor,
): string {
  return Buffer.from(
    JSON.stringify({
      f: fingerprint(filters),
      g: cursor.group,
      v: cursor.value,
      t: cursor.titleKey,
      i: cursor.id,
    }),
  ).toString('base64url')
}

/** The cursor a title list token carries, for the same filters. Undefined for the first page. */
export function decodeTitleListToken(
  token: string,
  filters: TitleListFilters,
): TitleCursor | undefined {
  if (!token) {
    return undefined
  }
  try {
    const parsed = tokenSchema.parse(
      JSON.parse(Buffer.from(token, 'base64url').toString('utf8')),
    )
    valueSchemas[filters.sort].parse(parsed.v)
    if (parsed.f !== fingerprint(filters)) {
      throw new Error('token was issued for other filters')
    }
    return {
      group: parsed.g,
      value: parsed.v,
      titleKey: parsed.t,
      id: parsed.i,
    }
  } catch {
    throw new ConnectError('page_token is not valid', Code.InvalidArgument)
  }
}
