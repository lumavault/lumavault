import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { LumaVaultClient } from '@lumavault/sdk'
import { Namespace } from '@lumavault/sdk/gen/lumavault/v1/storage_pb'
import type pg from 'pg'

import { LOOPBACK_HOSTS } from './constants'
import type { SeedContext } from './context'

const run = promisify(execFile)

/** What a playable file is made of: test patterns for video and steady tones for audio. */
export interface PlayableMedia {
  // The original first, then its copies. Each has its own tint, so a switch shows on screen.
  readonly videos: ReadonlyArray<{
    readonly size: string
    readonly hue: number
  }>
  // The file's default track first. Each is one steady tone, so a switch can be heard.
  readonly audio: ReadonlyArray<{
    readonly language: string
    readonly hertz: number
  }>
}

/** The Gateway objects of one playable file, in the order its media listed them. */
export interface StoredMedia {
  readonly videos: readonly StoredObject[]
  readonly audio: ReadonlyArray<StoredObject & { readonly language: string }>
}

interface StoredObject {
  readonly id: string
  readonly bytes: number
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
  { size, hue }: PlayableMedia['videos'][number],
): Promise<void> {
  await ffmpeg([
    ...['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=24`],
    ...['-t', String(SECONDS), '-vf', `hue=h=${hue},format=yuv420p`],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48'],
    ...['-movflags', FRAGMENTED, path],
  ])
}

async function makeAudio(path: string, hertz: number): Promise<void> {
  await ffmpeg([
    ...['-f', 'lavfi', '-i', `sine=frequency=${hertz}`, '-t', String(SECONDS)],
    ...['-c:a', 'aac', '-ac', '2', '-frag_duration', '2000000'],
    ...['-movflags', '+empty_moov+default_base_moof', path],
  ])
}

/** Throws unless the scenario's Postgres and Gateway are on this machine. */
export function requireLocalStack(ctx: SeedContext): void {
  const urls = [ctx.databaseUrl, ctx.gatewayUrl]
  if (!urls.every((url) => LOOPBACK_HOSTS.has(new URL(url).hostname))) {
    throw new Error('this scenario only writes to a stack on this machine')
  }
}

/** Makes the videos and audio tracks with ffmpeg and stores each one in the Gateway. */
export async function storePlayableMedia(
  ctx: SeedContext,
  media: PlayableMedia,
): Promise<StoredMedia> {
  const dir = await mkdtemp(join(tmpdir(), 'lumavault-seed-video-'))
  try {
    const videoPaths = media.videos.map(({ size }) => join(dir, `${size}.mp4`))
    const audioPaths = media.audio.map(({ language }) =>
      join(dir, `${language}.mp4`),
    )
    await Promise.all([
      ...media.videos.map((video, i) => makeVideo(videoPaths[i]!, video)),
      ...media.audio.map(({ hertz }, i) => makeAudio(audioPaths[i]!, hertz)),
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
    return {
      videos,
      audio: audio.map((object, i) => ({
        ...object,
        language: media.audio[i]!.language,
      })),
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Adds stored media to the library as the file of a movie or an episode and returns the file's
 * ID. Run it inside the caller's transaction.
 */
export async function addPlayableFile(
  db: pg.Client,
  target: { movieId: string } | { episodeId: string },
  filename: string,
  { videos, audio }: StoredMedia,
): Promise<string> {
  for (const { id, bytes } of [...videos, ...audio]) {
    await db.query(
      `insert into iam.object_claims (object_id, app, bytes)
       values ($1, 'cinema', $2)`,
      [id, bytes],
    )
  }
  const file = await db.query<{ id: string }>(
    `insert into cinema.media_files
       (filename, container, movie_id, episode_id, failed_copy_kinds, pending_copy_kinds)
     values ($1, 'mp4', $2, $3, '{}', '{}') returning id`,
    [
      filename,
      'movieId' in target ? target.movieId : null,
      'episodeId' in target ? target.episodeId : null,
    ],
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
  for (const [index, { id, language }] of audio.entries()) {
    await db.query(
      `insert into cinema.audio_tracks
         (media_file_id, stream_index, language, label, codec, channels, is_default, object_id)
       values ($1, $2, $3, '', 'aac', 2, $4, $5)`,
      [fileId, index + 1, language, index === 0, id],
    )
  }
  return fileId
}
