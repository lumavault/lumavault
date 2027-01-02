import pg from 'pg'

import { LOOPBACK_HOSTS } from './constants'
import type { SeedContext } from './context'
import { signInSuperAdmin } from './session'

const MIB = 1024 ** 2
// Far above real TMDB IDs, so seeded titles never collide with ones already in the library.
const FIRST_TMDB_ID = 990_000_001

type CopyKind = 'h264_1080p' | 'h264_720p' | 'h264_480p'

interface SeedVideo {
  readonly codec: string
  readonly width: number
  readonly height: number
  readonly mib: number
}

interface SeedFile {
  readonly title: string
  readonly year: number
  /** Set for an episode of a series named title. */
  readonly episode?: { season: number; number: number; title: string }
  /** The original first, then its copies. */
  readonly videos: readonly SeedVideo[]
  readonly failed?: readonly CopyKind[]
  /** Whether its surround track has a stereo fallback or can never get one. Left out, it waits. */
  readonly stereoFallback?: 'made' | 'failed'
}

const H264_1080P = { codec: 'avc1.640028', width: 1920, height: 1080 }
const H264_720P = { codec: 'avc1.64001f', width: 1280, height: 720 }
const H264_480P = { codec: 'avc1.64001e', width: 854, height: 480 }

const FILES: readonly SeedFile[] = [
  {
    title: 'Seed Copies Made',
    year: 2021,
    videos: [
      { codec: 'hvc1.2.4.L153.B0', width: 3840, height: 1600, mib: 2100 },
      { ...H264_1080P, height: 800, mib: 600 },
      { ...H264_720P, height: 534, mib: 280 },
      { ...H264_480P, height: 356, mib: 140 },
    ],
    stereoFallback: 'made',
  },
  {
    title: 'Seed Failed Copies',
    year: 2019,
    videos: [{ ...H264_1080P, mib: 700 }],
    failed: ['h264_720p', 'h264_480p'],
    stereoFallback: 'failed',
  },
  {
    title: 'Seed Series',
    year: 2020,
    episode: { season: 1, number: 2, title: 'Seed Episode' },
    videos: [
      { ...H264_1080P, mib: 400 },
      { ...H264_720P, mib: 150 },
    ],
    failed: ['h264_480p'],
  },
  {
    title: 'Seed Dolby Vision 5',
    year: 2022,
    videos: [{ codec: 'dvh1.05.06', width: 3840, height: 2160, mib: 1800 }],
    stereoFallback: 'made',
  },
  {
    title: 'Seed Waiting for Copies',
    year: 2018,
    videos: [{ ...H264_1080P, mib: 650 }],
  },
]

/** Claims a made-up object for the shared Cinema library and returns its ID. */
async function claim(
  db: pg.Client,
  name: string,
  mib: number,
): Promise<string> {
  const objectId = `seed-copies-${name}`
  await db.query(
    `insert into iam.object_claims (object_id, app, bytes)
     values ($1, 'cinema', $2)`,
    [objectId, Math.round(mib * MIB)],
  )
  return objectId
}

async function addTitle(
  db: pg.Client,
  file: SeedFile,
  tmdbId: number,
): Promise<{ movieId: string | null; episodeId: string | null }> {
  if (!file.episode) {
    const { rows } = await db.query<{ id: string }>(
      `insert into cinema.movies (tmdb_id, title, release_year)
       values ($1, $2, $3) returning id`,
      [tmdbId, file.title, file.year],
    )
    return { movieId: rows[0]!.id, episodeId: null }
  }
  const { season, number, title } = file.episode
  const { rows } = await db.query<{ id: string }>(
    `with series as (
       insert into cinema.series (tmdb_id, title, first_air_year)
       values ($1, $2, $3) returning id
     )
     insert into cinema.episodes
       (series_id, tmdb_id, season_number, episode_number, title)
     select id, $1, $4, $5, $6 from series returning id`,
    [tmdbId, file.title, file.year, season, number, title],
  )
  return { movieId: null, episodeId: rows[0]!.id }
}

async function addFile(
  db: pg.Client,
  file: SeedFile,
  index: number,
): Promise<void> {
  const { movieId, episodeId } = await addTitle(db, file, FIRST_TMDB_ID + index)
  const { rows } = await db.query<{ id: string }>(
    `insert into cinema.media_files
       (filename, movie_id, episode_id, failed_copy_kinds, pending_copy_kinds,
        conversion_rule_version, added_at)
     values ($1, $2, $3, $4, '{}', 1, now() - make_interval(mins => $5)) returning id`,
    [
      `${file.title.replaceAll(' ', '.')}.${file.year}.mkv`,
      movieId,
      episodeId,
      file.failed ?? [],
      index,
    ],
  )
  const fileId = rows[0]!.id

  for (const [rank, video] of file.videos.entries()) {
    const objectId = await claim(db, `${index}-video-${rank}`, video.mib)
    // The oldest variant is the original, so each copy is a second newer.
    await db.query(
      `insert into cinema.video_variants (media_file_id, object_id, created_at)
       values ($1, $2, now() + make_interval(secs => $3))`,
      [fileId, objectId, rank],
    )
    await db.query(
      `insert into cinema.object_layouts
         (object_id, size_bytes, codec, width, height, video_range, fragments)
       values ($1, $2, $3, $4, $5, 'sdr', '[]')`,
      [objectId, video.mib * MIB, video.codec, video.width, video.height],
    )
  }

  await db.query(
    `insert into cinema.audio_tracks
       (media_file_id, stream_index, language, label, codec, channels, is_default,
        object_id, aac_fallback_object_id, stereo_fallback_object_id,
        stereo_fallback_failed)
     values ($1, 1, 'en', '', 'eac3', 6, true, $2, $3, $5, $6),
            ($1, 2, 'en', 'Commentary', 'aac', 2, false, $4, null, null, false)`,
    [
      fileId,
      await claim(db, `${index}-audio`, 220),
      await claim(db, `${index}-fallback`, 90),
      await claim(db, `${index}-commentary`, 60),
      file.stereoFallback === 'made'
        ? await claim(db, `${index}-stereo`, 50)
        : null,
      file.stereoFallback === 'failed',
    ],
  )
  await db.query(
    `insert into cinema.subtitle_tracks
       (media_file_id, object_id, language, is_forced)
     values ($1, $2, 'en', false), ($1, $3, 'es', true)`,
    [
      fileId,
      await claim(db, `${index}-subtitle-en`, 0.12),
      await claim(db, `${index}-subtitle-es`, 0.01),
    ],
  )
}

/**
 * Library titles with copies made, failed, waiting and held back for Dolby Vision 5. Each has one
 * surround track: two wait for a stereo fallback, two have one and one can never get one. Rows go
 * straight into Postgres, since real copies need the downloader and a real video, and name objects
 * the Gateway does not hold, so these titles show in the Portal but do not play.
 */
export async function cinemaCopies(ctx: SeedContext): Promise<void> {
  if (!LOOPBACK_HOSTS.has(new URL(ctx.databaseUrl).hostname)) {
    throw new Error('this scenario only writes to a Postgres on this machine')
  }
  await signInSuperAdmin(ctx)

  const db = new pg.Client({ connectionString: ctx.databaseUrl })
  await db.connect()
  try {
    const { rowCount } = await db.query(
      'select 1 from cinema.movies where tmdb_id = $1',
      [FIRST_TMDB_ID],
    )
    if (rowCount) {
      ctx.log('The seeded Cinema titles already exist')
      return
    }
    await db.query('begin')
    for (const [index, file] of FILES.entries()) {
      await addFile(db, file, index)
    }
    await db.query('commit')
    ctx.log(`Added ${FILES.length} Cinema titles`)
  } finally {
    await db.end()
  }
}
