import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { LumaVaultClient } from '@lumavault/sdk'
import { Namespace } from '@lumavault/sdk/gen/lumavault/v1/storage_pb'
import pg from 'pg'

import { LOOPBACK_HOSTS } from './constants'
import type { SeedContext } from './context'

const run = promisify(execFile)

interface PlayableMovie {
  // Apart from the IDs the cinema-copies scenario uses, and far above real ones.
  readonly tmdbId: number
  readonly title: string
  // The original first, then its copies. Each has its own tint, so a switch shows on screen.
  readonly videos: ReadonlyArray<{
    readonly size: string
    readonly hue: number
  }>
  // The file's default track first. Each is one steady tone, so a switch can be heard.
  readonly audio: ReadonlyArray<{
    readonly language: string
    readonly hertz: number
    /** A 5.1 track with its tone in the centre speaker, where a film's dialogue is. */
    readonly surround?: boolean
  }>
  readonly originalLanguage?: string
  readonly mainAudioLanguage?: string
}

const PLAYABLE_COPIES: PlayableMovie = {
  tmdbId: 990_100_001,
  title: 'Seed Playable Copies',
  videos: [
    { size: '1920x1080', hue: 0 },
    { size: '1280x720', hue: 120 },
    { size: '854x480', hue: 240 },
  ],
  audio: [{ language: 'en', hertz: 330 }],
}

const MAIN_AUDIO: PlayableMovie = {
  tmdbId: 990_100_002,
  title: 'Seed Main Audio',
  videos: [{ size: '1280x720', hue: 60 }],
  audio: [
    { language: 'te', hertz: 220 },
    { language: 'hi', hertz: 660 },
  ],
  originalLanguage: 'te',
  mainAudioLanguage: 'hi',
}

const SURROUND: PlayableMovie = {
  tmdbId: 990_100_003,
  title: 'Seed Surround',
  videos: [{ size: '1280x720', hue: 180 }],
  audio: [
    { language: 'en', hertz: 440, surround: true },
    { language: 'hi', hertz: 660 },
  ],
}

const SECONDS = 180

const FRAGMENTED = '+frag_keyframe+empty_moov+default_base_moof'

async function ffmpeg(args: string[]): Promise<void> {
  try {
    await run('ffmpeg', ['-v', 'error', '-y', ...args])
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('this scenario makes its video with ffmpeg; install it')
    }
    throw err
  }
}

async function makeVideo(
  path: string,
  { size, hue }: PlayableMovie['videos'][number],
): Promise<void> {
  await ffmpeg([
    ...['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`],
    ...['-t', String(SECONDS), '-vf', `hue=h=${hue},format=yuv420p`],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48'],
    ...['-movflags', FRAGMENTED, path],
  ])
}

async function makeAudio(
  path: string,
  { hertz, surround }: PlayableMovie['audio'][number],
): Promise<void> {
  const codec = surround
    ? ['-af', 'pan=5.1|FC=c0', '-c:a', 'eac3', '-b:a', '640k']
    : ['-c:a', 'aac', '-ac', '2']
  await ffmpeg([
    ...['-f', 'lavfi', '-i', `sine=frequency=${hertz}`, '-t', String(SECONDS)],
    ...[...codec, '-frag_duration', '2000000'],
    ...['-movflags', '+delay_moov+default_base_moof', path],
  ])
}

/**
 * Adds one movie that plays. The video is a test pattern made with ffmpeg and stored in the
 * Gateway. The stack must be set up already.
 */
async function addPlayableMovie(
  ctx: SeedContext,
  movie: PlayableMovie,
): Promise<void> {
  const urls = [ctx.databaseUrl, ctx.gatewayUrl]
  if (!urls.every((url) => LOOPBACK_HOSTS.has(new URL(url).hostname))) {
    throw new Error('this scenario only writes to a stack on this machine')
  }

  const db = new pg.Client({ connectionString: ctx.databaseUrl })
  await db.connect()
  const dir = await mkdtemp(join(tmpdir(), 'lumavault-seed-video-'))
  try {
    const { rowCount } = await db.query(
      'select 1 from cinema.movies where tmdb_id = $1',
      [movie.tmdbId],
    )
    if (rowCount) {
      ctx.log(`${movie.title} already exists`)
      return
    }

    ctx.log('Making the test video')
    const videoPaths = movie.videos.map(({ size }) => join(dir, `${size}.mp4`))
    const audioPaths = movie.audio.map(({ language }) =>
      join(dir, `${language}.mp4`),
    )
    await Promise.all([
      ...movie.videos.map((video, i) => makeVideo(videoPaths[i]!, video)),
      ...movie.audio.map((track, i) => makeAudio(audioPaths[i]!, track)),
    ])

    const gateway = new LumaVaultClient({
      baseUrl: ctx.gatewayUrl,
      serviceKey: ctx.serviceKey,
    })
    const store = async (path: string) => {
      const prepared = await gateway.prepareUpload(await readFile(path))
      const { id } = await gateway.upload(prepared, {
        namespace: Namespace.CINEMA,
        filename: 'seed-playable.mp4',
        mimeType: 'video/mp4',
      })
      return { id, bytes: prepared.sizeBytes }
    }
    const videos = await Promise.all(videoPaths.map(store))
    const audio = await Promise.all(audioPaths.map(store))

    await db.query('begin')
    for (const { id, bytes } of [...videos, ...audio]) {
      await db.query(
        `insert into iam.object_claims (object_id, app, bytes)
         values ($1, 'cinema', $2)`,
        [id, bytes],
      )
    }
    const row = await db.query<{ id: string }>(
      `insert into cinema.movies (tmdb_id, title, release_year, original_language)
       values ($1, $2, 2024, $3) returning id`,
      [movie.tmdbId, movie.title, movie.originalLanguage ?? null],
    )
    const movieId = row.rows[0]!.id
    if (movie.mainAudioLanguage) {
      await db.query(
        `insert into cinema.title_audio (kind, tmdb_id, language)
         values ('movie', $1, $2)
         on conflict (kind, tmdb_id) do update set language = excluded.language`,
        [movie.tmdbId, movie.mainAudioLanguage],
      )
    }
    const file = await db.query<{ id: string }>(
      `insert into cinema.media_files
         (filename, movie_id, failed_copy_kinds, pending_copy_kinds)
       values ($1, $2, '{}', '{}') returning id`,
      [`${movie.title.replaceAll(' ', '.')}.2024.mkv`, movieId],
    )
    const fileId = file.rows[0]!.id
    for (const [rank, { id }] of videos.entries()) {
      // The oldest variant is the original, so each copy is a second newer.
      await db.query(
        `insert into cinema.video_variants (media_file_id, object_id, created_at)
         values ($1, $2, now() + make_interval(secs => $3))`,
        [fileId, id, rank],
      )
    }
    for (const [index, { language, surround }] of movie.audio.entries()) {
      await db.query(
        `insert into cinema.audio_tracks
           (media_file_id, stream_index, language, label, codec, channels, is_default, object_id)
         values ($1, $2, $3, '', $4, $5, $6, $7)`,
        [
          fileId,
          index + 1,
          language,
          surround ? 'eac3' : 'aac',
          surround ? 6 : 2,
          index === 0,
          audio[index]!.id,
        ],
      )
    }
    await db.query('commit')
    ctx.log(`Added ${movie.title}. In Cinema, open /watch/movie/${movieId}`)
  } finally {
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
}

/** One movie at 1080p with 720p and 480p copies, to try the player's quality menu locally. */
export function cinemaPlayable(ctx: SeedContext): Promise<void> {
  return addPlayableMovie(ctx, PLAYABLE_COPIES)
}

/**
 * One Telugu movie whose main audio is Hindi, with a low tone as its Telugu track, the file's
 * default, and a high tone as its Hindi track.
 */
export function cinemaMainAudio(ctx: SeedContext): Promise<void> {
  return addPlayableMovie(ctx, MAIN_AUDIO)
}

/**
 * One movie with an English 5.1 track that has no stereo fallback yet, and a Hindi stereo track
 * that needs none. A running downloader makes the fallback.
 */
export function cinemaSurround(ctx: SeedContext): Promise<void> {
  return addPlayableMovie(ctx, SURROUND)
}
