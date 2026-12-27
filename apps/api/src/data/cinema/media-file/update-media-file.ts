import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { and, eq, inArray, ne, not } from 'drizzle-orm'

import { listMediaFileObjectIds } from './get-media-file-objects.js'
import { titleHasActiveJob } from './get-redownloadable-media-file.js'
import type {
  BackfillReasonValue,
  BackfillStateValue,
  LinkMediaFileResult,
  MediaFileMatchTarget,
  MediaFileRow,
} from './types.js'

/** Locks one media file row FOR UPDATE inside a transaction, returning null when missing. */
export async function lockMediaFileById(
  db: DbOrTx,
  mediaFileId: string,
): Promise<MediaFileRow | null> {
  const [row] = await db
    .select()
    .from(cinemaMediaFiles)
    .where(eq(cinemaMediaFiles.id, uuid(mediaFileId)))
    .for('update')
    .catch(noRowsOnBadUuid)
  return row ?? null
}

export interface LinkMediaFileInput {
  mediaFileId: string
  target: MediaFileMatchTarget
  /** When true, removes any other original file on the target and returns its objects for release. */
  replaceExisting: boolean
  /** When true, leaves already-matched files untouched so background work never clobbers manual matches. */
  onlyIfUnmatched?: boolean
}

/**
 * Links a media file to a movie or episode, enforcing one original file per target.
 * Call inside a transaction that has already upserted and locked the target catalog row.
 */
export async function linkMediaFileToTarget(
  db: DbOrTx,
  input: LinkMediaFileInput,
): Promise<LinkMediaFileResult> {
  const [current] = await db
    .select()
    .from(cinemaMediaFiles)
    .where(eq(cinemaMediaFiles.id, uuid(input.mediaFileId)))
    .for('update')
    .catch(noRowsOnBadUuid)
  if (!current) {
    return { status: 'not_found' }
  }

  if (
    input.onlyIfUnmatched &&
    (current.movieId !== null || current.episodeId !== null)
  ) {
    return { status: 'already_matched' }
  }

  const sameTarget =
    input.target.kind === 'movie'
      ? current.movieId === input.target.movieId && current.episodeId === null
      : current.episodeId === input.target.episodeId && current.movieId === null
  if (sameTarget) {
    return {
      status: 'linked',
      file: current,
      replacedFileId: null,
      replacedObjectIds: [],
    }
  }

  const targetColumn =
    input.target.kind === 'movie'
      ? cinemaMediaFiles.movieId
      : cinemaMediaFiles.episodeId
  const targetId =
    input.target.kind === 'movie'
      ? input.target.movieId
      : input.target.episodeId

  let replacedFileId: string | null = null
  let replacedObjectIds: string[] = []
  if (current.kind === 'original') {
    const [existing] = await db
      .select()
      .from(cinemaMediaFiles)
      .where(
        and(
          eq(targetColumn, uuid(targetId)),
          eq(cinemaMediaFiles.kind, 'original'),
          ne(cinemaMediaFiles.id, current.id),
        ),
      )
      .for('update')
    if (existing) {
      if (!input.replaceExisting) {
        return { status: 'target_occupied' }
      }
      // Collect every owned object before the cascade removes the rows that name them.
      replacedObjectIds = await listMediaFileObjectIds(db, existing.id)
      // Remove the old original first so the partial unique index accepts the new link.
      await db
        .delete(cinemaMediaFiles)
        .where(eq(cinemaMediaFiles.id, existing.id))
      replacedFileId = existing.id
    }
  }

  const [updated] = await db
    .update(cinemaMediaFiles)
    .set(
      input.target.kind === 'movie'
        ? { movieId: input.target.movieId, episodeId: null }
        : { movieId: null, episodeId: input.target.episodeId },
    )
    .where(eq(cinemaMediaFiles.id, current.id))
    .returning()

  return {
    status: 'linked',
    file: updated!,
    replacedFileId,
    replacedObjectIds,
  }
}

/**
 * Makes a media file stop naming its MP4, so it plays only from its HLS pieces. Queue the MP4
 * for release in the same transaction, or nothing points at its bytes any more.
 */
export async function clearMediaFileMp4(
  db: DbOrTx,
  mediaFileId: string,
): Promise<void> {
  await db
    .update(cinemaMediaFiles)
    .set({ objectId: null })
    .where(eq(cinemaMediaFiles.id, mediaFileId))
}

/** Records when the upgrade worker last looked for a better copy of a file. */
export async function setMediaFileUpgradeCheckedAt(
  db: DbOrTx,
  mediaFileId: string,
  checkedAt: Date,
): Promise<void> {
  await db
    .update(cinemaMediaFiles)
    .set({ upgradeCheckedAt: checkedAt })
    .where(eq(cinemaMediaFiles.id, mediaFileId))
}

/** Stores how many match tries in a row failed for a file and when the matcher may try again. */
export async function updateMediaFileMatchRetry(
  db: DbOrTx,
  mediaFileId: string,
  retry: { matchFailures: number; nextMatchAt: Date | null },
): Promise<void> {
  await db
    .update(cinemaMediaFiles)
    .set(retry)
    .where(eq(cinemaMediaFiles.id, mediaFileId))
}

/** Sets the copies a file still waits for and the ones that failed for it. */
export async function setMediaFileCopyKinds(
  db: DbOrTx,
  mediaFileId: string,
  kinds: Pick<MediaFileRow, 'pendingCopyKinds' | 'failedCopyKinds'>,
): Promise<void> {
  await db
    .update(cinemaMediaFiles)
    .set(kinds)
    .where(eq(cinemaMediaFiles.id, mediaFileId))
}

/** Records where a file stands in the re-download backfill, and which sweep put it there. */
export async function setMediaFileBackfillState(
  db: DbOrTx,
  mediaFileId: string,
  state: BackfillStateValue,
  reason: BackfillReasonValue,
): Promise<void> {
  await db
    .update(cinemaMediaFiles)
    .set({ backfillState: state, backfillReason: reason })
    .where(eq(cinemaMediaFiles.id, mediaFileId))
}

/**
 * Marks every queued backfill file whose title has no queued or downloading re-download as
 * failed: its job ended without replacing it, or was cancelled. Returns how many.
 */
export async function failStrandedBackfills(db: DbOrTx): Promise<number> {
  const f = cinemaMediaFiles
  const stranded = db
    .select({ id: f.id })
    .from(f)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(
      and(
        eq(f.backfillState, 'queued'),
        not(titleHasActiveJob(db, 'redownload')),
      ),
    )
  const rows = await db
    .update(f)
    .set({ backfillState: 'failed' })
    .where(inArray(f.id, stranded))
    .returning({ id: f.id })
  return rows.length
}
