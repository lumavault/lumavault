import { activeClaimOn, uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaSubtitleTracks } from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { asc, desc, eq } from 'drizzle-orm'

import type { SubtitleTrackRow } from './types.js'

/** One subtitle track by ID, or null when missing or not a UUID. */
export async function getSubtitleTrackById(
  db: DbOrTx,
  subtitleTrackId: string,
): Promise<SubtitleTrackRow | null> {
  const [row] = await db
    .select()
    .from(cinemaSubtitleTracks)
    .where(eq(cinemaSubtitleTracks.id, uuid(subtitleTrackId)))
    .catch(noRowsOnBadUuid)
  return row ?? null
}

/** One subtitle track by its Storage Gateway object ID, or null when missing. */
export async function getSubtitleTrackByObjectId(
  db: DbOrTx,
  objectId: string,
): Promise<SubtitleTrackRow | null> {
  const [row] = await db
    .select()
    .from(cinemaSubtitleTracks)
    .where(eq(cinemaSubtitleTracks.objectId, objectId))
  return row ?? null
}

/**
 * Active subtitle tracks for one media file, filtered to unreleased object claims and ordered
 * consistently with default non-forced tracks first.
 */
export async function listActiveSubtitleTracksByMediaFileId(
  db: DbOrTx,
  mediaFileId: string,
): Promise<SubtitleTrackRow[]> {
  const rows = await db
    .select({ track: cinemaSubtitleTracks })
    .from(cinemaSubtitleTracks)
    .innerJoin(
      iamObjectClaims,
      activeClaimOn(iamObjectClaims, cinemaSubtitleTracks.objectId),
    )
    .where(eq(cinemaSubtitleTracks.mediaFileId, uuid(mediaFileId)))
    .orderBy(
      desc(cinemaSubtitleTracks.isDefault),
      asc(cinemaSubtitleTracks.isForced),
      asc(cinemaSubtitleTracks.label),
      asc(cinemaSubtitleTracks.language),
      asc(cinemaSubtitleTracks.addedAt),
      asc(cinemaSubtitleTracks.id),
    )
    .catch(noRowsOnBadUuid)
  return rows.map((row) => row.track)
}

/** Every subtitle object ID currently attached to one media file, for cleanup on removal. */
export async function listSubtitleObjectIdsByMediaFileId(
  db: DbOrTx,
  mediaFileId: string,
): Promise<string[]> {
  const rows = await db
    .select({ objectId: cinemaSubtitleTracks.objectId })
    .from(cinemaSubtitleTracks)
    .where(eq(cinemaSubtitleTracks.mediaFileId, uuid(mediaFileId)))
    .orderBy(asc(cinemaSubtitleTracks.addedAt), asc(cinemaSubtitleTracks.id))
    .catch(noRowsOnBadUuid)
  return rows.map((row) => row.objectId)
}
