import { randomUUID } from 'node:crypto'
import pg from 'pg'

import { LOOPBACK_HOSTS } from './constants'
import type { SeedContext } from './context'
import { signInSuperAdmin } from './session'

const MIB = 1024 ** 2
// Apart from the IDs the other Cinema scenarios use, and far above real ones.
const SERIES_TMDB_ID = 990_200_001
const SERIES_TITLE = 'Seed Bulk Delete Show'
const SEASONS = 2
const EPISODES_PER_SEASON = 3
const UNMATCHED_FILES = 4
const SUBTITLE_LANGUAGES = ['en', 'es', 'fr'] as const

/** Claims a made-up object for the shared Cinema library and returns its ID. */
async function claim(db: pg.Client, mib: number): Promise<string> {
  // A new ID each time: a deleted file's claim stays behind as released, so its ID is taken.
  const objectId = `seed-bulk-delete-${randomUUID()}`
  await db.query(
    `insert into iam.object_claims (object_id, app, bytes)
     values ($1, 'cinema', $2)`,
    [objectId, Math.round(mib * MIB)],
  )
  return objectId
}

/**
 * Adds one library file with a single video, matched to an episode when episodeId is set.
 * Returns the file's ID and whether this call added it.
 */
async function addFile(
  db: pg.Client,
  filename: string,
  episodeId: string | null,
): Promise<{ id: string; added: boolean }> {
  const existing = await db.query<{ id: string }>(
    'select id from cinema.media_files where filename = $1',
    [filename],
  )
  if (existing.rows[0]) {
    return { id: existing.rows[0].id, added: false }
  }
  const { rows } = await db.query<{ id: string }>(
    `insert into cinema.media_files
       (filename, container, episode_id, failed_copy_kinds, pending_copy_kinds)
     values ($1, 'mp4', $2, '{}', '{}') returning id`,
    [filename, episodeId],
  )
  const id = rows[0]!.id
  await db.query(
    `insert into cinema.video_variants (media_file_id, object_id)
     values ($1, $2)`,
    [id, await claim(db, 300)],
  )
  return { id, added: true }
}

/** Adds the subtitle tracks the file is missing and returns how many it added. */
async function addSubtitles(db: pg.Client, fileId: string): Promise<number> {
  const { rows } = await db.query<{ language: string }>(
    'select language from cinema.subtitle_tracks where media_file_id = $1',
    [fileId],
  )
  const present = new Set(rows.map((row) => row.language))
  const missing = SUBTITLE_LANGUAGES.filter((code) => !present.has(code))
  for (const language of missing) {
    await db.query(
      `insert into cinema.subtitle_tracks
         (media_file_id, object_id, language, is_forced)
       values ($1, $2, $3, false)`,
      [fileId, await claim(db, 0.1), language],
    )
  }
  return missing.length
}

/**
 * Library files to try deleting many at once: unmatched files to select in the table, a series
 * with two seasons to delete by season or by show, and one file with several subtitle tracks.
 * Rows go straight into Postgres and name objects the Gateway does not hold, so the files show
 * in the Portal and can be deleted, but do not play. A later run puts back whatever was deleted.
 */
export async function cinemaBulkDelete(ctx: SeedContext): Promise<void> {
  if (!LOOPBACK_HOSTS.has(new URL(ctx.databaseUrl).hostname)) {
    throw new Error('this scenario only writes to a Postgres on this machine')
  }
  await signInSuperAdmin(ctx)

  const db = new pg.Client({ connectionString: ctx.databaseUrl })
  await db.connect()
  try {
    await db.query('begin')
    let files = 0
    const series = await db.query<{ id: string }>(
      `insert into cinema.series (tmdb_id, title, first_air_year)
       values ($1, $2, 2022)
       on conflict (tmdb_id) do update set title = excluded.title returning id`,
      [SERIES_TMDB_ID, SERIES_TITLE],
    )
    for (let season = 1; season <= SEASONS; season++) {
      for (let number = 1; number <= EPISODES_PER_SEASON; number++) {
        const episode = await db.query<{ id: string }>(
          `insert into cinema.episodes
             (series_id, tmdb_id, season_number, episode_number, title)
           values ($1, $2, $3, $4, $5)
           on conflict (tmdb_id) do update set title = excluded.title returning id`,
          [
            series.rows[0]!.id,
            SERIES_TMDB_ID + season * 100 + number,
            season,
            number,
            `Seed Episode ${number}`,
          ],
        )
        const { added } = await addFile(
          db,
          `Seed.Bulk.Delete.Show.S0${season}E0${number}.mkv`,
          episode.rows[0]!.id,
        )
        files += Number(added)
      }
    }

    let subtitles = 0
    for (let n = 1; n <= UNMATCHED_FILES; n++) {
      const file = await addFile(
        db,
        `Seed.Bulk.Delete.Unmatched.${n}.mkv`,
        null,
      )
      files += Number(file.added)
      if (n === 1) {
        subtitles = await addSubtitles(db, file.id)
      }
    }
    await db.query('commit')
    ctx.log(
      `Added ${files} files and ${subtitles} subtitle tracks for ${SERIES_TITLE} and the unmatched files`,
    )
  } finally {
    await db.end()
  }
}
