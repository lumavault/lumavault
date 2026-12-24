import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { and, asc, desc, eq, gte, isNull, lte, not, or, sql } from 'drizzle-orm'

import {
  redownloadableFromRow,
  redownloadColumns,
  titleHasActiveJob,
} from './get-redownloadable-media-file.js'
import type { RedownloadableMediaFile } from './types.js'

/**
 * Matched files the copy backfill may fetch again, in the order it does: HEVC and AV1 originals
 * before H.264 ones, 4K remuxes last in each group, then newest first. Left out are files made by
 * a rule older than ruleVersion, which get their copies when that rule's re-download replaces
 * them, and hand uploads with them, since they have no rule. So are files whose copies are still
 * on their way at now, files queued or failed in the backfill, files already fetched again for
 * their copies, and titles with an active job. Which copies a file wants is for the copy rule.
 */
export async function getCopyBackfillMediaFiles(
  db: DbOrTx,
  filter: { ruleVersion: number; now: Date },
): Promise<RedownloadableMediaFile[]> {
  const f = cinemaMediaFiles
  const rows = await db
    .select(redownloadColumns)
    .from(f)
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, f.movieId))
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, f.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .where(
      and(
        gte(f.conversionRuleVersion, filter.ruleVersion),
        or(
          isNull(f.backfillState),
          // No reason means a re-download for a missing audio language, not one for copies.
          and(
            eq(f.backfillState, 'done'),
            or(isNull(f.backfillReason), eq(f.backfillReason, 'old_rule')),
          ),
        ),
        or(
          isNull(f.pendingCopiesUntil),
          lte(f.pendingCopiesUntil, filter.now),
          eq(f.pendingCopyKinds, []),
        ),
        not(titleHasActiveJob(db)),
      ),
    )
    // False sorts before true.
    .orderBy(
      sql`${f.videoCodec} = 'h264'`,
      sql`${f.matchedPreset} = '4k_remux'`,
      desc(f.addedAt),
      asc(f.id),
    )
  return rows.flatMap(redownloadableFromRow)
}
