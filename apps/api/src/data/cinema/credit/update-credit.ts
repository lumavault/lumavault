import { createPeople } from '#/data/cinema/person/create-person.js'
import {
  belongsToTitle,
  titleOwner,
  type TitleRef,
} from '#/data/cinema/title.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaCredits } from '#/db/schemas/cinema/discovery.js'
import type { TmdbCastMember, TmdbPerson } from '#/lib/tmdb/index.js'

import type { CreditRole } from './types.js'

/**
 * Replaces a title's cast and crew, storing each person once. Crew are directors of a movie
 * or creators of a series. List order is the stored position within each role. A person
 * createPeople skipped is left out.
 */
export async function updateTitleCredits(
  db: DbOrTx,
  title: TitleRef,
  credits: { cast: TmdbCastMember[]; crew: TmdbPerson[] },
): Promise<void> {
  const personIds = await createPeople(db, [...credits.cast, ...credits.crew])
  await db.delete(cinemaCredits).where(belongsToTitle(cinemaCredits, title))

  const owner = titleOwner(title)
  const crewRole: CreditRole = title.kind === 'movie' ? 'director' : 'creator'
  const cast = credits.cast.filter((c) => personIds.has(c.tmdbId))
  const crew = credits.crew.filter((c) => personIds.has(c.tmdbId))
  const rows = [
    ...cast.map((c, position) => ({
      ...owner,
      personId: personIds.get(c.tmdbId)!,
      role: 'cast' as const,
      character: c.character || null,
      position,
    })),
    ...crew.map((c, position) => ({
      ...owner,
      personId: personIds.get(c.tmdbId)!,
      role: crewRole,
      character: null,
      position,
    })),
  ]
  if (rows.length > 0) {
    await db.insert(cinemaCredits).values(rows)
  }
}
