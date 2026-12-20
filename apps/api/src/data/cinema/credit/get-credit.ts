import { belongsToTitle, type TitleRef } from '#/data/cinema/title.js'
import { activeClaimOn, likeContains } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaCredits, cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { asc, eq, ilike } from 'drizzle-orm'

import type { TitleCredit } from './types.js'

/**
 * A title's cast and crew with each person, by role then position. A person's photo object
 * ID is null unless its claim is active, like poster art.
 */
export async function getTitleCredits(
  db: DbOrTx,
  title: TitleRef,
): Promise<TitleCredit[]> {
  const rows = await db
    .select({
      credit: {
        role: cinemaCredits.role,
        character: cinemaCredits.character,
        position: cinemaCredits.position,
      },
      person: { id: cinemaPeople.id, name: cinemaPeople.name },
      photo: { objectId: iamObjectClaims.objectId },
    })
    .from(cinemaCredits)
    .innerJoin(cinemaPeople, eq(cinemaPeople.id, cinemaCredits.personId))
    .leftJoin(
      iamObjectClaims,
      activeClaimOn(iamObjectClaims, cinemaPeople.photoObjectId),
    )
    .where(belongsToTitle(cinemaCredits, title))
    .orderBy(asc(cinemaCredits.role), asc(cinemaCredits.position))
  return rows.map((row) => ({
    ...row.credit,
    person: { ...row.person, photoObjectId: row.photo?.objectId ?? null },
  }))
}

/** The title column a credits subquery returns, for movies or series. */
type CreditTitleColumn = 'movieId' | 'seriesId'

/** A subquery of the movie or series IDs that credit a person in any role. */
export function getTitleIdsCreditingPerson(
  db: DbOrTx,
  column: CreditTitleColumn,
  personId: string,
) {
  return db
    .select({ id: cinemaCredits[column] })
    .from(cinemaCredits)
    .where(eq(cinemaCredits.personId, personId))
}

/**
 * A subquery of the movie or series IDs that credit anyone whose name contains the text,
 * ignoring case. The trigram index on names keeps the contains match fast.
 */
export function getTitleIdsCreditingName(
  db: DbOrTx,
  column: CreditTitleColumn,
  text: string,
) {
  return db
    .select({ id: cinemaCredits[column] })
    .from(cinemaCredits)
    .innerJoin(cinemaPeople, eq(cinemaPeople.id, cinemaCredits.personId))
    .where(ilike(cinemaPeople.name, likeContains(text)))
}
