import { artSlotDue, artSlotNeedsSync } from '#/data/cinema/art.js'
import {
  activeClaimOn,
  keysetAfterTz,
  keysetOrder,
  type PageCursor,
} from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import type { PersonPhotoTarget } from './types.js'

const photoClaim = alias(iamObjectClaims, 'person_photo_claim')

/** Lists people whose photo needs copying, replacing, or clearing and is due now, oldest first. */
export async function getPeopleNeedingPhoto(
  db: DbOrTx,
  options: { after?: PageCursor; limit: number; now: Date },
): Promise<PersonPhotoTarget[]> {
  const rows = await db
    .select({
      person: cinemaPeople,
      photoClaim: { objectId: photoClaim.objectId },
    })
    .from(cinemaPeople)
    .leftJoin(photoClaim, activeClaimOn(photoClaim, cinemaPeople.photoObjectId))
    .where(
      and(
        artSlotNeedsSync(
          cinemaPeople.photoPath,
          cinemaPeople.photoSyncedPath,
          cinemaPeople.photoObjectId,
          photoClaim.objectId,
        ),
        artSlotDue(
          cinemaPeople.photoPath,
          cinemaPeople.photoNextTryAt,
          cinemaPeople.photoGaveUpPath,
          options.now,
        ),
        options.after
          ? keysetAfterTz(
              cinemaPeople.createdAt,
              cinemaPeople.id,
              options.after,
            )
          : undefined,
      ),
    )
    .orderBy(...keysetOrder(cinemaPeople.createdAt, cinemaPeople.id))
    .limit(options.limit)

  return rows.map((row) => ({
    id: row.person.id,
    createdAt: row.person.createdAt,
    photoPath: row.person.photoPath,
    photoSyncedPath: row.person.photoSyncedPath,
    photoObjectId: row.person.photoObjectId,
    photoClaimActive: row.photoClaim !== null,
    photoRetry: {
      failures: row.person.photoFailures,
      nextTryAt: row.person.photoNextTryAt,
      gaveUpPath: row.person.photoGaveUpPath,
    },
  }))
}
