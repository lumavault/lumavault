import { activeClaimOn, likeContains, uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaCredits, cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and, eq, exists, ilike, isNull } from 'drizzle-orm'

import type { PersonSummary } from './types.js'

/**
 * A stored person by ID, or null when there is none or the ID is malformed. The photo object
 * ID is null unless its claim is active, like poster art.
 */
export async function getPersonById(
  db: DbOrTx,
  personId: string,
): Promise<PersonSummary | null> {
  const [row] = await db
    .select({
      person: { id: cinemaPeople.id, name: cinemaPeople.name },
      photo: { objectId: iamObjectClaims.objectId },
    })
    .from(cinemaPeople)
    .leftJoin(
      iamObjectClaims,
      activeClaimOn(iamObjectClaims, cinemaPeople.photoObjectId),
    )
    .where(eq(cinemaPeople.id, uuid(personId)))
    .catch(noRowsOnBadUuid)
  return row
    ? { ...row.person, photoObjectId: row.photo?.objectId ?? null }
    : null
}

/**
 * Up to limit people credited on a library title of the given kinds whose name contains the
 * text, ignoring case, the same name match the title list uses. Evicted titles count, as their
 * credits stay stored.
 */
export async function getCreditedPeopleByName(
  db: DbOrTx,
  text: string,
  kinds: { movies: boolean; series: boolean },
  limit: number,
): Promise<PersonSummary[]> {
  const rows = await db
    .select({
      person: { id: cinemaPeople.id, name: cinemaPeople.name },
      photo: { objectId: iamObjectClaims.objectId },
    })
    .from(cinemaPeople)
    .leftJoin(
      iamObjectClaims,
      activeClaimOn(iamObjectClaims, cinemaPeople.photoObjectId),
    )
    .where(
      and(
        ilike(cinemaPeople.name, likeContains(text)),
        exists(
          db
            .select({ id: cinemaCredits.id })
            .from(cinemaCredits)
            .where(
              and(
                eq(cinemaCredits.personId, cinemaPeople.id),
                kinds.movies ? undefined : isNull(cinemaCredits.movieId),
                kinds.series ? undefined : isNull(cinemaCredits.seriesId),
              ),
            ),
        ),
      ),
    )
    .orderBy(cinemaPeople.id)
    .limit(limit)
  return rows.map((row) => ({
    ...row.person,
    photoObjectId: row.photo?.objectId ?? null,
  }))
}
