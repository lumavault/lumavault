import { activeClaimOn } from '#/data/sql.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaObjectLayouts,
  cinemaSeries,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { and, asc, desc, eq, gt, isNotNull, ne, or } from 'drizzle-orm'

import type { CopyPlanMediaFile, PendingCopies } from './types.js'

/** Every media file that still waits for copies a finished download will add, as of now. */
export async function listPendingCopies(
  db: DbOrTx,
  now: Date,
): Promise<PendingCopies[]> {
  const f = cinemaMediaFiles
  return db
    .select({ durationMs: f.durationMs, pendingCopyKinds: f.pendingCopyKinds })
    .from(f)
    .where(and(gt(f.pendingCopiesUntil, now), ne(f.pendingCopyKinds, [])))
}

/**
 * Every media file matched to a movie or episode that has a video variant, newest first, with
 * each variant's size and saved layout oldest first, the copy kinds that failed for it, and its
 * title. The copy rule reads which copies each file still wants from these. Unmatched files are
 * left out, since no re-download can serve them.
 */
export async function listCopyPlanMediaFiles(
  db: DbOrTx,
): Promise<CopyPlanMediaFile[]> {
  const rows = await db
    .select({
      file: {
        id: cinemaMediaFiles.id,
        durationMs: cinemaMediaFiles.durationMs,
        failedCopyKinds: cinemaMediaFiles.failedCopyKinds,
      },
      movie: {
        title: cinemaMovies.title,
        releaseYear: cinemaMovies.releaseYear,
      },
      episode: {
        seasonNumber: cinemaEpisodes.seasonNumber,
        episodeNumber: cinemaEpisodes.episodeNumber,
      },
      series: { title: cinemaSeries.title },
      objectId: cinemaVideoVariants.objectId,
      sizeBytes: iamObjectClaims.bytes,
      layout: {
        codec: cinemaObjectLayouts.codec,
        width: cinemaObjectLayouts.width,
        height: cinemaObjectLayouts.height,
        videoRange: cinemaObjectLayouts.videoRange,
        sizeBytes: cinemaObjectLayouts.sizeBytes,
      },
    })
    .from(cinemaMediaFiles)
    .innerJoin(
      cinemaVideoVariants,
      eq(cinemaVideoVariants.mediaFileId, cinemaMediaFiles.id),
    )
    .leftJoin(
      cinemaObjectLayouts,
      eq(cinemaObjectLayouts.objectId, cinemaVideoVariants.objectId),
    )
    .leftJoin(
      iamObjectClaims,
      activeClaimOn(iamObjectClaims, cinemaVideoVariants.objectId),
    )
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, cinemaMediaFiles.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, cinemaMediaFiles.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(
      or(
        isNotNull(cinemaMediaFiles.movieId),
        isNotNull(cinemaMediaFiles.episodeId),
      ),
    )
    .orderBy(
      desc(cinemaMediaFiles.addedAt),
      asc(cinemaMediaFiles.id),
      asc(cinemaVideoVariants.createdAt),
      asc(cinemaVideoVariants.id),
    )
  const files: CopyPlanMediaFile[] = []
  for (const row of rows) {
    let file = files.at(-1)
    if (file?.id !== row.file.id) {
      const { movie, episode, series } = row
      file = { ...row.file, movie, episode, series, variants: [] }
      files.push(file)
    }
    file.variants.push({
      objectId: row.objectId,
      sizeBytes: row.sizeBytes ?? 0n,
      layout: row.layout,
    })
  }
  return files
}
