import pg from 'pg'

import { LOOPBACK_HOSTS, SEED_MEMBER } from './constants'
import type { SeedContext } from './context'
import { householdMember } from './household-member'

/** Frieren, a real Japanese show, so sources can be asked about it. */
export const SEED_SHOW = { tmdbId: 209867, title: 'Frieren' } as const

// The first season's stored episodes, with a language per audio track. Null is an untagged one.
const STORED_EPISODES = [
  { number: 1, languages: ['ja'] },
  { number: 2, languages: ['ja', null] },
] as const

/** Real movies: a Telugu one stored in Telugu only, and an English one stored in English. */
export const SEED_MOVIES = {
  rrr: { tmdbId: 579974, title: 'RRR', language: 'te' },
  arrival: { tmdbId: 329865, title: 'Arrival', language: 'en' },
} as const

// Episodes on their way, both requested by the seed member.
const QUEUED_EPISODE = 3
const RUNNING_EPISODE = 4
// So far off that the queued episode is never searched for or downloaded, and that the running
// one, which no downloader holds, is never taken back.
const FAR_OFF = '2099-01-01T00:00:00Z'

/** Runs a statement that gives one row and returns its ID. */
async function rowId(
  db: pg.Client,
  sql: string,
  values: unknown[],
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(sql, values)
  return rows[0]!.id
}

async function addStoredEpisode(
  db: pg.Client,
  seriesId: string,
  { number, languages }: (typeof STORED_EPISODES)[number],
): Promise<void> {
  const episodeId = await rowId(
    db,
    `insert into cinema.episodes
       (series_id, tmdb_id, season_number, episode_number, title)
     values ($1, $2, 1, $3, $4) returning id`,
    [seriesId, 990_200_000 + number, number, `Episode ${number}`],
  )
  const fileId = await rowId(
    db,
    `insert into cinema.media_files
       (filename, container, episode_id, height, video_codec, duration_ms, matched_preset,
        failed_copy_kinds, pending_copy_kinds)
     values ($1, 'mp4', $2, 2160, 'hevc', 1500000, '4k', '{}', '{}') returning id`,
    [`Seed.Frieren.S01E0${number}.mkv`, episodeId],
  )
  for (const [index, language] of languages.entries()) {
    await db.query(
      `insert into cinema.audio_tracks (media_file_id, stream_index, language)
       values ($1, $2, $3)`,
      [fileId, index + 1, language],
    )
  }
  // Only files that a job downloaded are ever replaced.
  await db.query(
    `insert into cinema.download_jobs
       (tmdb_series_id, season_number, episode_number, display_title, priority, status,
        media_file_id, original_language)
     values ($1, 1, $2, $3, 'medium', 'ready', $4, 'ja')`,
    [SEED_SHOW.tmdbId, number, `${SEED_SHOW.title} S01E0${number}`, fileId],
  )
}

async function addStoredMovie(
  db: pg.Client,
  { tmdbId, title, language }: (typeof SEED_MOVIES)[keyof typeof SEED_MOVIES],
): Promise<void> {
  const movieId = await rowId(
    db,
    `insert into cinema.movies (tmdb_id, title, original_language)
     values ($1, $2, $3) returning id`,
    [tmdbId, title, language],
  )
  const fileId = await rowId(
    db,
    `insert into cinema.media_files
       (filename, container, movie_id, height, video_codec, duration_ms, matched_preset,
        failed_copy_kinds, pending_copy_kinds)
     values ($1, 'mp4', $2, 2160, 'hevc', 7200000, '4k', '{}', '{}') returning id`,
    [`Seed.${title}.mkv`, movieId],
  )
  await db.query(
    `insert into cinema.audio_tracks (media_file_id, stream_index, language)
     values ($1, 1, $2)`,
    [fileId, language],
  )
  await db.query(
    `insert into cinema.download_jobs
       (tmdb_movie_id, display_title, priority, status, media_file_id, original_language)
     values ($1, $2, 'medium', 'ready', $3, $4)`,
    [tmdbId, title, fileId, language],
  )
}

async function addRequestedEpisodes(
  db: pg.Client,
  userId: string,
): Promise<void> {
  const queuedId = await rowId(
    db,
    `insert into cinema.download_jobs
       (tmdb_series_id, season_number, episode_number, display_title, priority,
        original_language, release_at, next_rank_at)
     values ($1, 1, $2, $3, 'medium', 'ja', $4, $4) returning id`,
    [
      SEED_SHOW.tmdbId,
      QUEUED_EPISODE,
      `${SEED_SHOW.title} S01E0${QUEUED_EPISODE}`,
      FAR_OFF,
    ],
  )
  const runningId = await rowId(
    db,
    `insert into cinema.download_jobs
       (tmdb_series_id, season_number, episode_number, display_title, priority,
        original_language, status, lease_token, lease_expires_at)
     values ($1, 1, $2, $3, 'medium', 'ja', 'downloading', gen_random_uuid(), $4) returning id`,
    [
      SEED_SHOW.tmdbId,
      RUNNING_EPISODE,
      `${SEED_SHOW.title} S01E0${RUNNING_EPISODE}`,
      FAR_OFF,
    ],
  )
  for (const jobId of [queuedId, runningId]) {
    await db.query(
      `insert into cinema.requests (user_id, job_id, priority) values ($1, $2, 'medium')`,
      [userId, jobId],
    )
  }
}

async function addMissingMovies(
  ctx: SeedContext,
  db: pg.Client,
): Promise<void> {
  for (const movie of Object.values(SEED_MOVIES)) {
    const { rowCount } = await db.query(
      'select 1 from cinema.movies where tmdb_id = $1',
      [movie.tmdbId],
    )
    if (rowCount) {
      ctx.log(`${movie.title} already exists`)
      continue
    }
    await db.query('begin')
    await addStoredMovie(db, movie)
    await db.query('commit')
    ctx.log(`Added ${movie.title}`)
  }
}

/**
 * A Japanese show with a Japanese-only episode, one with an untagged track beside it, a queued
 * episode that is not out yet and a running one, plus a Telugu and an English movie, each stored
 * in its own language. The household-member scenario's member requested the two episodes on their
 * way. The upgrade worker looks for English for the first episode only. The stored files have no
 * video, so they do not play, and the running download never moves.
 */
export async function cinemaMissingLanguage(ctx: SeedContext): Promise<void> {
  if (!LOOPBACK_HOSTS.has(new URL(ctx.databaseUrl).hostname)) {
    throw new Error('this scenario only writes to a Postgres on this machine')
  }
  await householdMember(ctx)

  const db = new pg.Client({ connectionString: ctx.databaseUrl })
  await db.connect()
  try {
    await addMissingMovies(ctx, db)
    const { rowCount } = await db.query(
      'select 1 from cinema.series where tmdb_id = $1',
      [SEED_SHOW.tmdbId],
    )
    if (rowCount) {
      ctx.log(`${SEED_SHOW.title} already exists`)
      return
    }
    await db.query('begin')
    const seriesId = await rowId(
      db,
      `insert into cinema.series (tmdb_id, title, original_language)
       values ($1, $2, 'ja') returning id`,
      [SEED_SHOW.tmdbId, SEED_SHOW.title],
    )
    for (const episode of STORED_EPISODES) {
      await addStoredEpisode(db, seriesId, episode)
    }
    const memberId = await rowId(
      db,
      'select id from auth."user" where email = $1',
      [SEED_MEMBER.email],
    )
    await addRequestedEpisodes(db, memberId)
    await db.query('commit')
    ctx.log(
      `Added ${SEED_SHOW.title} with two stored episodes, a queued one and a running one`,
    )
  } finally {
    await db.end()
  }
}
