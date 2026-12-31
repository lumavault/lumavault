import pg from 'pg'

import {
  addPlayableFile,
  requireLocalStack,
  storePlayableMedia,
  type PlayableMedia,
} from './cinema-video'
import type { SeedContext } from './context'

interface PlayableMovie extends PlayableMedia {
  // Apart from the IDs the cinema-copies scenario uses, and far above real ones.
  readonly tmdbId: number
  readonly title: string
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

/**
 * Adds one movie that plays. The video is a test pattern made with ffmpeg and stored in the
 * Gateway. The stack must be set up already.
 */
async function addPlayableMovie(
  ctx: SeedContext,
  movie: PlayableMovie,
): Promise<void> {
  requireLocalStack(ctx)

  const db = new pg.Client({ connectionString: ctx.databaseUrl })
  await db.connect()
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
    const media = await storePlayableMedia(ctx, movie)

    await db.query('begin')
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
    await addPlayableFile(
      db,
      { movieId },
      `${movie.title.replaceAll(' ', '.')}.2024.mkv`,
      media,
    )
    await db.query('commit')
    ctx.log(`Added ${movie.title}. In Cinema, open /watch/movie/${movieId}`)
  } finally {
    await db.end()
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
