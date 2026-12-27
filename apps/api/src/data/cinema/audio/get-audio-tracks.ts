import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import { uuid } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaAudioTracks,
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm'

import type { AudioTrackRow, StoredAudioTrack } from './types.js'

/** Lists audio tracks for one media file, ordered with default tracks first, then by stream index. */
export async function listAudioTracksByMediaFileId(
  db: DbOrTx,
  mediaFileId: string,
): Promise<AudioTrackRow[]> {
  return db
    .select()
    .from(cinemaAudioTracks)
    .where(eq(cinemaAudioTracks.mediaFileId, uuid(mediaFileId)))
    .orderBy(
      desc(cinemaAudioTracks.isDefault),
      asc(cinemaAudioTracks.streamIndex),
    )
    .catch(noRowsOnBadUuid)
}

/** The audio tracks of the given media files, by media file ID. Files without any are left out. */
export async function getAudioTracksByMediaFileIds(
  db: DbOrTx,
  mediaFileIds: string[],
): Promise<Map<string, AudioTrackRow[]>> {
  const rows = await db
    .select()
    .from(cinemaAudioTracks)
    .where(inArray(cinemaAudioTracks.mediaFileId, mediaFileIds))
  const byFile = new Map<string, AudioTrackRow[]>()
  for (const row of rows) {
    byFile.set(row.mediaFileId, [...(byFile.get(row.mediaFileId) ?? []), row])
  }
  return byFile
}

/**
 * The audio tracks of the stored copies of the given movies and episodes, each with the title it
 * belongs to, default tracks first and then by stream index. Reads whole seasons, so it can
 * return episodes that were not asked for.
 */
export async function listStoredAudioTracks(
  db: DbOrTx,
  targets: readonly DownloadTarget[],
): Promise<StoredAudioTrack[]> {
  const movieIds = targets.flatMap((t) =>
    t.kind === 'movie' ? [t.tmdbMovieId] : [],
  )
  const episodes = targets.flatMap((t) => (t.kind === 'episode' ? [t] : []))
  const order = [
    desc(cinemaAudioTracks.isDefault),
    asc(cinemaAudioTracks.streamIndex),
  ]
  const [movieRows, episodeRows] = await Promise.all([
    db
      .select({ track: cinemaAudioTracks, tmdbMovieId: cinemaMovies.tmdbId })
      .from(cinemaAudioTracks)
      .innerJoin(
        cinemaMediaFiles,
        eq(cinemaMediaFiles.id, cinemaAudioTracks.mediaFileId),
      )
      .innerJoin(cinemaMovies, eq(cinemaMovies.id, cinemaMediaFiles.movieId))
      .where(
        and(
          eq(cinemaMediaFiles.kind, 'original'),
          inArray(cinemaMovies.tmdbId, movieIds),
        ),
      )
      .orderBy(...order),
    db
      .select({
        track: cinemaAudioTracks,
        tmdbSeriesId: cinemaSeries.tmdbId,
        seasonNumber: cinemaEpisodes.seasonNumber,
        episodeNumber: cinemaEpisodes.episodeNumber,
      })
      .from(cinemaAudioTracks)
      .innerJoin(
        cinemaMediaFiles,
        eq(cinemaMediaFiles.id, cinemaAudioTracks.mediaFileId),
      )
      .innerJoin(
        cinemaEpisodes,
        eq(cinemaEpisodes.id, cinemaMediaFiles.episodeId),
      )
      .innerJoin(cinemaSeries, eq(cinemaSeries.id, cinemaEpisodes.seriesId))
      .where(
        and(
          eq(cinemaMediaFiles.kind, 'original'),
          inArray(cinemaSeries.tmdbId, [
            ...new Set(episodes.map((e) => e.tmdbSeriesId)),
          ]),
          inArray(cinemaEpisodes.seasonNumber, [
            ...new Set(episodes.map((e) => e.seasonNumber)),
          ]),
        ),
      )
      .orderBy(...order),
  ])
  return [
    ...movieRows.map(({ track, tmdbMovieId }) => ({
      target: { kind: 'movie' as const, tmdbMovieId },
      track,
    })),
    ...episodeRows.map(({ track, ...episode }) => ({
      target: { kind: 'episode' as const, ...episode },
      track,
    })),
  ]
}

/** An audio track row by its rendition or AAC fallback object ID, or null when unattached. */
export async function getAudioTrackByObjectId(
  db: DbOrTx,
  objectId: string,
): Promise<AudioTrackRow | null> {
  const [row] = await db
    .select()
    .from(cinemaAudioTracks)
    .where(
      or(
        eq(cinemaAudioTracks.objectId, objectId),
        eq(cinemaAudioTracks.aacFallbackObjectId, objectId),
      ),
    )
  return row ?? null
}
