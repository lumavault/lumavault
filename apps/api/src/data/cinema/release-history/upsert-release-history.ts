import type { DbOrTx } from '#/db/index.js'
import { cinemaReleaseHistory } from '#/db/schemas/cinema/release-history.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { eq, sql } from 'drizzle-orm'

import type {
  RecordReleaseFailureInput,
  RecordReleaseMissingAudioInput,
  RecordReleaseSuccessInput,
  ReleaseHistoryMetadata,
  ReleaseHistoryRow,
  ReleaseHistoryTarget,
} from './types.js'

const t = cinemaReleaseHistory

function targetColumns(target: ReleaseHistoryTarget) {
  if (target.kind === 'movie') {
    return {
      tmdbMovieId: target.tmdbMovieId,
      tmdbSeriesId: null,
      seasonNumber: null,
    }
  }
  return {
    tmdbMovieId: null,
    tmdbSeriesId: target.tmdbSeriesId,
    seasonNumber: target.seasonNumber,
  }
}

function conflictConfig(target: ReleaseHistoryTarget) {
  if (target.kind === 'movie') {
    return {
      target: [t.tmdbMovieId, t.infoHash],
      targetWhere: sql`${t.tmdbMovieId} is not null`,
    }
  }
  if (target.seasonNumber !== null) {
    return {
      target: [t.tmdbSeriesId, t.seasonNumber, t.infoHash],
      targetWhere: sql`${t.tmdbSeriesId} is not null and ${t.seasonNumber} is not null`,
    }
  }
  return {
    target: [t.tmdbSeriesId, t.infoHash],
    targetWhere: sql`${t.tmdbSeriesId} is not null and ${t.seasonNumber} is null`,
  }
}

// A source may be deleted while a job is in flight; drop the reference instead of failing the write.
async function resolveSourceId(
  db: DbOrTx,
  sourceId: string | null | undefined,
): Promise<string | null> {
  if (!sourceId) {
    return null
  }
  const [row] = await db
    .select({ id: cinemaSources.id })
    .from(cinemaSources)
    .where(eq(cinemaSources.id, sourceId))
  return row?.id ?? null
}

function metadataForInsert(
  input: ReleaseHistoryMetadata,
  sourceId: string | null,
) {
  return {
    sourceId,
    trackers: input.trackers ?? [],
    packScope: input.packScope ?? null,
    matchedPreset: input.matchedPreset ?? null,
    videoCodec: input.videoCodec ?? null,
    container: input.container ?? null,
    releaseType: input.releaseType ?? null,
    releaseGroup: input.releaseGroup ?? null,
    bingeGroup: input.bingeGroup ?? null,
  }
}

// On conflict, only non-null incoming metadata overwrites existing values so later outcomes
// that lack a field keep earlier confirmed details.
function metadataForUpdate(
  input: ReleaseHistoryMetadata,
  sourceId: string | null,
) {
  return {
    ...(sourceId !== null ? { sourceId } : {}),
    ...(input.trackers && input.trackers.length > 0
      ? { trackers: input.trackers }
      : {}),
    ...(input.packScope != null ? { packScope: input.packScope } : {}),
    ...(input.matchedPreset != null
      ? { matchedPreset: input.matchedPreset }
      : {}),
    ...(input.videoCodec != null ? { videoCodec: input.videoCodec } : {}),
    ...(input.container != null ? { container: input.container } : {}),
    ...(input.releaseType != null ? { releaseType: input.releaseType } : {}),
    ...(input.releaseGroup != null ? { releaseGroup: input.releaseGroup } : {}),
    ...(input.bingeGroup != null ? { bingeGroup: input.bingeGroup } : {}),
  }
}

/**
 * Records a successful torrent download for a movie, season, or multi-season pack.
 * Marks the release good (clearing any prior bad status), increments successCount,
 * adds stallCount, and updates confirmed metadata.
 */
export async function recordReleaseSuccess(
  db: DbOrTx,
  input: RecordReleaseSuccessInput,
): Promise<ReleaseHistoryRow> {
  const now = input.now ?? new Date()
  const infoHash = input.infoHash.trim().toLowerCase()
  const stalls = Math.max(0, input.stallCount ?? 0)
  const sourceId = await resolveSourceId(db, input.sourceId)
  const conflict = conflictConfig(input.target)

  const [row] = await db
    .insert(t)
    .values({
      ...targetColumns(input.target),
      infoHash,
      status: 'good',
      successCount: 1,
      failureCount: 0,
      stallCount: stalls,
      lastUsedAt: now,
      ...metadataForInsert(input, sourceId),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: conflict.target,
      targetWhere: conflict.targetWhere,
      set: {
        status: 'good',
        successCount: sql`${t.successCount} + 1`,
        stallCount: sql`${t.stallCount} + ${stalls}`,
        lastUsedAt: now,
        updatedAt: now,
        ...metadataForUpdate(input, sourceId),
      },
    })
    .returning()
  return row!
}

/**
 * Records a failed torrent download for a movie, season, or multi-season pack.
 * A single failure marks the release bad, increments failureCount, and updates metadata.
 */
export async function recordReleaseFailure(
  db: DbOrTx,
  input: RecordReleaseFailureInput,
): Promise<ReleaseHistoryRow> {
  const now = input.now ?? new Date()
  const infoHash = input.infoHash.trim().toLowerCase()
  const sourceId = await resolveSourceId(db, input.sourceId)
  const conflict = conflictConfig(input.target)

  const [row] = await db
    .insert(t)
    .values({
      ...targetColumns(input.target),
      infoHash,
      status: 'bad',
      successCount: 0,
      failureCount: 1,
      stallCount: 0,
      lastUsedAt: now,
      ...metadataForInsert(input, sourceId),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: conflict.target,
      targetWhere: conflict.targetWhere,
      set: {
        status: 'bad',
        failureCount: sql`${t.failureCount} + 1`,
        lastUsedAt: now,
        updatedAt: now,
        ...metadataForUpdate(input, sourceId),
      },
    })
    .returning()
  return row!
}

/**
 * Records audio languages a torrent was found to lack, added to any found before. The release is
 * marked neither good nor bad, since a title set to another language may still want it.
 */
export async function recordReleaseMissingAudio(
  db: DbOrTx,
  input: RecordReleaseMissingAudioInput,
): Promise<void> {
  const conflict = conflictConfig(input.target)
  await db
    .insert(t)
    .values({
      ...targetColumns(input.target),
      infoHash: input.infoHash.trim().toLowerCase(),
      missingAudio: input.languages,
    })
    .onConflictDoUpdate({
      target: conflict.target,
      targetWhere: conflict.targetWhere,
      set: {
        missingAudio: sql`array(select distinct unnest(${t.missingAudio} || excluded.missing_audio))`,
      },
    })
}
