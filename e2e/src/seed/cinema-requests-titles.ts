import type pg from 'pg'

import {
  addPlayableFile,
  type PlayableMedia,
  type StoredMedia,
} from './cinema-video'

const DAY_HOURS = 24
const DAY_MS = DAY_HOURS * 60 * 60 * 1000

/** One download job of a title, with the viewer's request on it. */
export interface SeedJob {
  readonly status: 'queued' | 'downloading' | 'ready' | 'unavailable'
  /** How long ago the viewer's request was made. */
  readonly askedHoursAgo: number
  /** How long ago a ready or unavailable job ended. */
  readonly endedHoursAgo?: number
  /** The app queued it for the viewer, who did not ask for it. */
  readonly autoQueued?: boolean
  /** A queued job waits for an air date this many days ahead. */
  readonly airsInDays?: number
  /** A downloading job that turns ready a minute into the run. */
  readonly finishes?: boolean
}

interface SeedMovie {
  readonly tmdbId: number
  readonly title: string
  readonly year: number
  /** Oldest first. The movie has a file when the newest one is ready. */
  readonly jobs: readonly SeedJob[]
}

interface SeedShow {
  readonly tmdbId: number
  readonly title: string
  readonly year: number
  readonly episodes: ReadonlyArray<{
    readonly season: number
    readonly number: number
    readonly title: string
    /** Oldest first. The episode has a file when the newest one is ready. */
    readonly jobs: readonly SeedJob[]
  }>
}

// TMDB IDs apart from the ones the other Cinema scenarios use, and far above real ones.
export const SEED_MOVIES = [
  {
    tmdbId: 990_300_001,
    title: 'Seed Queued Movie',
    year: 2021,
    jobs: [{ status: 'queued', askedHoursAgo: 0.5 }],
  },
  {
    tmdbId: 990_300_002,
    title: 'Seed Failed Movie',
    year: 2019,
    jobs: [{ status: 'unavailable', askedHoursAgo: 28, endedHoursAgo: 24 }],
  },
  {
    tmdbId: 990_300_003,
    title: 'Seed Twice Failed Movie',
    year: 2018,
    jobs: [
      { status: 'unavailable', askedHoursAgo: 80, endedHoursAgo: 76 },
      { status: 'unavailable', askedHoursAgo: 8, endedHoursAgo: 5 },
    ],
  },
  {
    tmdbId: 990_300_004,
    title: 'Seed Ready Movie',
    year: 2022,
    jobs: [{ status: 'ready', askedHoursAgo: 5, endedHoursAgo: 4 }],
  },
  {
    tmdbId: 990_300_005,
    title: 'Seed Old Ready Movie',
    year: 2020,
    jobs: [
      {
        status: 'ready',
        askedHoursAgo: 10 * DAY_HOURS,
        endedHoursAgo: 9 * DAY_HOURS,
      },
    ],
  },
] as const satisfies readonly SeedMovie[]

export const SEED_SHOWS = [
  {
    tmdbId: 990_300_100,
    title: 'Seed Mixed Show',
    year: 2023,
    episodes: [
      {
        season: 1,
        number: 1,
        title: 'Arrived Yesterday',
        jobs: [{ status: 'ready', askedHoursAgo: 30, endedHoursAgo: 26 }],
      },
      {
        season: 1,
        number: 2,
        title: 'Arrived Today',
        jobs: [{ status: 'ready', askedHoursAgo: 6, endedHoursAgo: 3 }],
      },
      {
        season: 1,
        number: 3,
        title: 'Downloading',
        jobs: [{ status: 'downloading', askedHoursAgo: 2 }],
      },
      {
        season: 1,
        number: 4,
        title: 'Ready in a Minute',
        jobs: [{ status: 'downloading', askedHoursAgo: 2, finishes: true }],
      },
      {
        season: 1,
        number: 5,
        title: 'Downloaded Twice',
        // The first copy was deleted three days after it arrived, and the app queued the
        // episode again.
        jobs: [
          {
            status: 'ready',
            askedHoursAgo: 4 * DAY_HOURS,
            endedHoursAgo: 3 * DAY_HOURS,
          },
          { status: 'queued', askedHoursAgo: 1.2, autoQueued: true },
        ],
      },
      {
        season: 1,
        number: 6,
        title: 'In Line',
        jobs: [{ status: 'queued', askedHoursAgo: 1 }],
      },
      {
        season: 2,
        number: 1,
        title: 'Not Aired Yet',
        jobs: [
          {
            status: 'queued',
            askedHoursAgo: 0.9,
            autoQueued: true,
            airsInDays: 14,
          },
        ],
      },
    ],
  },
  {
    tmdbId: 990_300_200,
    title: 'Seed Ready Show',
    year: 2022,
    episodes: [
      {
        season: 1,
        number: 1,
        title: 'First Arrival',
        jobs: [{ status: 'ready', askedHoursAgo: 50, endedHoursAgo: 48 }],
      },
      {
        season: 1,
        number: 2,
        title: 'Second Arrival',
        jobs: [{ status: 'ready', askedHoursAgo: 50, endedHoursAgo: 47 }],
      },
      {
        season: 1,
        number: 3,
        title: 'Third Arrival',
        jobs: [{ status: 'ready', askedHoursAgo: 50, endedHoursAgo: 46 }],
      },
    ],
  },
] as const satisfies readonly SeedShow[]

/** A seeded movie or episode with its library row. */
export interface Title {
  /** The ID of its movie or episode row in the library. */
  readonly libraryId: string
  readonly kind: 'movie' | 'episode'
  /** The job columns that name it: the movie, or the series, season and episode. */
  readonly target: readonly (number | null)[]
  readonly displayTitle: string
  readonly episodeTitle: string | null
  readonly media: PlayableMedia
  readonly jobs: readonly SeedJob[]
}

/** The air date of an episode that airs this many days from now, as TMDB writes it. */
export function airDateIn(days: number): string {
  return new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)
}

// A small test pattern with its own tint for each title, so a reviewer can tell which one plays.
function mediaFor(index: number): PlayableMedia {
  return {
    videos: [{ size: '640x360', hue: (index * 47) % 360 }],
    audio: [{ language: 'en', hertz: 330 }],
  }
}

/** True when the title's newest job is ready, so the title has a file. */
export function hasFile(title: Title): boolean {
  return title.jobs.at(-1)?.status === 'ready'
}

/** Adds the library rows the seeded titles lack and returns every title. */
export async function addLibraryTitles(db: pg.Client): Promise<Title[]> {
  const titles: Title[] = []
  for (const movie of SEED_MOVIES) {
    const { rows } = await db.query<{ id: string }>(
      `insert into cinema.movies (tmdb_id, title, release_year)
       values ($1, $2, $3)
       on conflict (tmdb_id) do update set title = excluded.title returning id`,
      [movie.tmdbId, movie.title, movie.year],
    )
    titles.push({
      libraryId: rows[0]!.id,
      kind: 'movie',
      target: [movie.tmdbId, null, null, null],
      displayTitle: `${movie.title} (${movie.year})`,
      episodeTitle: null,
      media: mediaFor(titles.length),
      jobs: movie.jobs,
    })
  }
  for (const show of SEED_SHOWS) {
    const series = await db.query<{ id: string }>(
      `insert into cinema.series (tmdb_id, title, first_air_year)
       values ($1, $2, $3)
       on conflict (tmdb_id) do update set title = excluded.title returning id`,
      [show.tmdbId, show.title, show.year],
    )
    for (const episode of show.episodes) {
      const airsInDays = episode.jobs
        .map((job: SeedJob) => job.airsInDays)
        .find((days) => days !== undefined)
      const { rows } = await db.query<{ id: string }>(
        `insert into cinema.episodes
           (series_id, tmdb_id, season_number, episode_number, title, air_date)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (tmdb_id) do update
           set title = excluded.title, air_date = excluded.air_date
         returning id`,
        [
          series.rows[0]!.id,
          show.tmdbId + episode.season * 10 + episode.number,
          episode.season,
          episode.number,
          episode.title,
          airsInDays === undefined ? null : airDateIn(airsInDays),
        ],
      )
      const pad = (n: number) => String(n).padStart(2, '0')
      titles.push({
        libraryId: rows[0]!.id,
        kind: 'episode',
        target: [null, show.tmdbId, episode.season, episode.number],
        displayTitle: `${show.title} S${pad(episode.season)}E${pad(episode.number)}`,
        episodeTitle: episode.title,
        media: mediaFor(titles.length),
        jobs: episode.jobs,
      })
    }
  }
  return titles
}

/** Adds stored media to the library as the title's file and returns the file's ID. */
export function addFile(
  db: pg.Client,
  title: Title,
  media: StoredMedia,
): Promise<string> {
  return addPlayableFile(
    db,
    title.kind === 'movie'
      ? { movieId: title.libraryId }
      : { episodeId: title.libraryId },
    `${title.displayTitle.replace(/[()]/g, '').replaceAll(' ', '.')}.mkv`,
    media,
  )
}
