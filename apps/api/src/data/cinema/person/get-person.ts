import { activeClaimOn, uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { eq } from 'drizzle-orm'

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
