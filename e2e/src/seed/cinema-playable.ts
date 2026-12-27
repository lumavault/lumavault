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

// Apart from the IDs the cinema-copies scenario uses, and far above real ones.
const TMDB_ID = 990_100_001
const TITLE = 'Seed Playable Copies'
const SECONDS = 180

// The original first, then its copies. Each size has its own tint, so a switch shows on screen.
const VIDEOS = [
  { size: '1920x1080', hue: 0 },
  { size: '1280x720', hue: 120 },
  { size: '854x480', hue: 240 },
] as const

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
  { size, hue }: (typeof VIDEOS)[number],
): Promise<void> {
  await ffmpeg([
    ...['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`],
    ...['-t', String(SECONDS), '-vf', `hue=h=${hue},format=yuv420p`],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48'],
    ...['-movflags', FRAGMENTED, path],
  ])
}

async function makeAudio(path: string): Promise<void> {
  await ffmpeg([
    ...['-f', 'lavfi', '-i', 'sine=frequency=330', '-t', String(SECONDS)],
    ...['-c:a', 'aac', '-ac', '2', '-frag_duration', '2000000'],
    ...['-movflags', '+empty_moov+default_base_moof', path],
  ])
}

/**
 * One movie that plays, at 1080p with 720p and 480p copies. The video is a test pattern made
 * with ffmpeg and stored in the Gateway, so the player's quality menu can be tried locally. The stack must be set up already.
 */
export async function cinemaPlayable(ctx: SeedContext): Promise<void> {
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
      [TMDB_ID],
    )
    if (rowCount) {
      ctx.log(`${TITLE} already exists`)
      return
    }

    ctx.log('Making the test video')
    const videoPaths = VIDEOS.map(({ size }) => join(dir, `${size}.mp4`))
    const audioPath = join(dir, 'audio.mp4')
    await Promise.all([
      ...VIDEOS.map((video, i) => makeVideo(videoPaths[i]!, video)),
      makeAudio(audioPath),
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
    const audio = await store(audioPath)

    await db.query('begin')
    for (const { id, bytes } of [...videos, audio]) {
      await db.query(
        `insert into iam.object_claims (object_id, app, bytes)
         values ($1, 'cinema', $2)`,
        [id, bytes],
      )
    }
    const movie = await db.query<{ id: string }>(
      `insert into cinema.movies (tmdb_id, title, release_year)
       values ($1, $2, 2024) returning id`,
      [TMDB_ID, TITLE],
    )
    const file = await db.query<{ id: string }>(
      `insert into cinema.media_files
         (filename, container, movie_id, failed_copy_kinds, pending_copy_kinds)
       values ('Seed.Playable.Copies.2024.mkv', 'mp4', $1, '{}', '{}') returning id`,
      [movie.rows[0]!.id],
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
    await db.query(
      `insert into cinema.audio_tracks
         (media_file_id, stream_index, language, label, codec, channels, is_default, object_id)
       values ($1, 1, 'en', '', 'aac', 2, true, $2)`,
      [fileId, audio.id],
    )
    await db.query('commit')
    ctx.log(`Added ${TITLE}. In Cinema, open /watch/movie/${movie.rows[0]!.id}`)
  } finally {
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
}
