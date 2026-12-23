import {
  activeClaimOn,
  keysetAfterTz,
  keysetOrder,
  likeContains,
  uuid,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaVideoVariants,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import {
  and,
  eq,
  exists,
  ilike,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import { mediaFileObjects } from './get-media-file-objects.js'
import type {
  MediaFileDetails,
  MediaFileFilterMode,
  MediaFileTarget,
  PlayableOriginalLookup,
} from './types.js'

const posterClaim = alias(iamObjectClaims, 'media_file_movie_poster_claim')

// Sizes add up every object the file owns that is still claimed, the bytes eviction counts. A
// file whose claims are all released still lists, at 0. Rows group by the primary key of each
// joined table, which lets the selected tables stay whole.
function selectMediaFiles(db: DbOrTx) {
  const objects = mediaFileObjects(db)
  return db
    .select({
      file: cinemaMediaFiles,
      sizeBytes:
        sql<bigint>`coalesce(sum(${iamObjectClaims.bytes}) filter (where ${iamObjectClaims.releasedAt} is null), 0)`.mapWith(
          BigInt,
        ),
      movie: cinemaMovies,
      moviePosterObjectId: posterClaim.objectId,
      episode: cinemaEpisodes,
      series: cinemaSeries,
    })
    .from(cinemaMediaFiles)
    .innerJoin(objects, eq(objects.mediaFileId, cinemaMediaFiles.id))
    .innerJoin(iamObjectClaims, eq(iamObjectClaims.objectId, objects.objectId))
    .leftJoin(cinemaMovies, eq(cinemaMovies.id, cinemaMediaFiles.movieId))
    .leftJoin(
      posterClaim,
      activeClaimOn(posterClaim, cinemaMovies.posterObjectId),
    )
    .leftJoin(cinemaEpisodes, eq(cinemaEpisodes.id, cinemaMediaFiles.episodeId))
    .leftJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
    .groupBy(
      cinemaMediaFiles.id,
      cinemaMovies.id,
      posterClaim.objectId,
      cinemaEpisodes.id,
      cinemaSeries.id,
    )
}

function filterCondition(filter: MediaFileFilterMode): SQL | undefined {
  switch (filter) {
    case 'all':
      return undefined
    case 'unmatched':
      return and(
        isNull(cinemaMediaFiles.movieId),
        isNull(cinemaMediaFiles.episodeId),
      )
    case 'matched':
      return or(
        isNotNull(cinemaMediaFiles.movieId),
        isNotNull(cinemaMediaFiles.episodeId),
      )
    case 'movies':
      return isNotNull(cinemaMediaFiles.movieId)
  }
}

/** A media file by ID with size and match details. Null when missing or the ID is not a UUID. */
export async function getMediaFileById(
  db: DbOrTx,
  mediaFileId: string,
): Promise<MediaFileDetails | null> {
  const [row] = await selectMediaFiles(db)
    .where(eq(cinemaMediaFiles.id, uuid(mediaFileId)))
    .catch(noRowsOnBadUuid)
  return row ?? null
}

/** A media file by its Storage Gateway object ID, with size and match details. */
export async function getMediaFileByObjectId(
  db: DbOrTx,
  objectId: string,
): Promise<MediaFileDetails | null> {
  const [row] = await selectMediaFiles(db).where(
    eq(cinemaMediaFiles.objectId, objectId),
  )
  return row ?? null
}

/**
 * A page of library media files ordered by added_at then ID, optionally filtered by match
 * status, series, search text, and whether the matcher's next try is due by dueAt.
 */
export async function getMediaFilePage(
  db: DbOrTx,
  page: {
    filter: MediaFileFilterMode
    query?: string
    seriesId?: string
    dueAt?: Date
    after?: PageCursor
    limit: number
  },
): Promise<MediaFileDetails[]> {
  const pattern = page.query ? likeContains(page.query) : undefined
  return selectMediaFiles(db)
    .where(
      and(
        filterCondition(page.filter),
        page.dueAt
          ? or(
              isNull(cinemaMediaFiles.nextMatchAt),
              lte(cinemaMediaFiles.nextMatchAt, page.dueAt),
            )
          : undefined,
        page.seriesId
          ? eq(cinemaEpisodes.seriesId, uuid(page.seriesId))
          : undefined,
        pattern
          ? or(
              ilike(cinemaMediaFiles.filename, pattern),
              ilike(cinemaMovies.title, pattern),
              ilike(cinemaSeries.title, pattern),
            )
          : undefined,
        page.after
          ? keysetAfterTz(
              cinemaMediaFiles.addedAt,
              cinemaMediaFiles.id,
              page.after,
            )
          : undefined,
      ),
    )
    .orderBy(...keysetOrder(cinemaMediaFiles.addedAt, cinemaMediaFiles.id))
    .limit(page.limit)
}

const variantClaim = alias(iamObjectClaims, 'media_file_variant_claim')

// Whether the joined file's MP4 still has an active claim.
function hasActiveMp4(db: DbOrTx): SQL<boolean> {
  return sql<boolean>`${exists(
    db
      .select({ one: sql`1` })
      .from(iamObjectClaims)
      .where(activeClaimOn(iamObjectClaims, cinemaMediaFiles.objectId)),
  )}`
}

// Whether one of the joined file's video variants still has an active claim.
function hasActiveVariant(db: DbOrTx): SQL<boolean> {
  return sql<boolean>`${exists(
    db
      .select({ one: sql`1` })
      .from(cinemaVideoVariants)
      .innerJoin(
        variantClaim,
        activeClaimOn(variantClaim, cinemaVideoVariants.objectId),
      )
      .where(eq(cinemaVideoVariants.mediaFileId, cinemaMediaFiles.id)),
  )}`
}

async function lookupOriginalForTarget(
  db: DbOrTx,
  targetTable: typeof cinemaMovies | typeof cinemaEpisodes,
  fileTargetColumn:
    typeof cinemaMediaFiles.movieId | typeof cinemaMediaFiles.episodeId,
  targetId: string,
): Promise<PlayableOriginalLookup> {
  const [row] = await db
    .select({
      targetId: targetTable.id,
      file: cinemaMediaFiles,
      hasMp4: hasActiveMp4(db),
      hasVariant: hasActiveVariant(db),
    })
    .from(targetTable)
    .leftJoin(
      cinemaMediaFiles,
      and(
        eq(fileTargetColumn, targetTable.id),
        eq(cinemaMediaFiles.kind, 'original'),
      ),
    )
    .where(eq(targetTable.id, uuid(targetId)))
    .limit(1)
    .catch(noRowsOnBadUuid)

  if (!row) {
    return { status: 'missing_target' }
  }
  // A file stored only as HLS pieces plays from its variant like one with an MP4.
  if (!row.file || !(row.hasMp4 || row.hasVariant)) {
    return { status: 'no_file' }
  }
  return {
    status: 'ok',
    source: { file: row.file, hasMp4: row.hasMp4 },
  }
}

/** Resolves a movie or episode and its original media file with an active MP4 or video variant. */
export function getOriginalMediaFileByTarget(
  db: DbOrTx,
  target: MediaFileTarget,
): Promise<PlayableOriginalLookup> {
  return target.kind === 'movie'
    ? lookupOriginalForTarget(
        db,
        cinemaMovies,
        cinemaMediaFiles.movieId,
        target.id,
      )
    : lookupOriginalForTarget(
        db,
        cinemaEpisodes,
        cinemaMediaFiles.episodeId,
        target.id,
      )
}
