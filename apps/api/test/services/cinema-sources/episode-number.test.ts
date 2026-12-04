import type { AddonClient, AddonEpisode } from '#/lib/addons/index.js'
import type { TmdbClient, TmdbSeasonSummary } from '#/lib/tmdb/index.js'
import {
  addonEpisodeNumber,
  matchEpisode,
} from '#/services/cinema-sources/episode-number.js'
import { describe, expect, it } from 'vitest'

function season(seasonNumber: number, episodeCount: number): TmdbSeasonSummary {
  return {
    seasonNumber,
    name: `Season ${seasonNumber}`,
    episodeCount,
    airDate: null,
  }
}

// Cinemeta's split of a series TMDB lists as one season of 59: 24, then 23, then 12.
const SPLIT: AddonEpisode[] = [
  { season: 0, episode: 1, released: '2021-12-24' },
  ...[24, 23, 12].flatMap((count, i) =>
    Array.from({ length: count }, (_, e) => ({
      season: i + 1,
      episode: e + 1,
      released: null,
    })),
  ),
]
const ONE_SEASON = [season(0, 1), season(1, 59)]

describe('matchEpisode', () => {
  it('counts through Cinemeta seasons when it lacks the TMDB numbers', () => {
    expect(
      matchEpisode({ season: 1, episode: 38 }, null, ONE_SEASON, SPLIT),
    ).toEqual({ season: 2, episode: 14 })
    expect(
      matchEpisode({ season: 1, episode: 59 }, null, ONE_SEASON, SPLIT),
    ).toEqual({ season: 3, episode: 12 })
  })

  it('keeps TMDB numbers Cinemeta also has, or that it cannot place', () => {
    expect(
      matchEpisode({ season: 1, episode: 24 }, null, ONE_SEASON, SPLIT),
    ).toEqual({ season: 1, episode: 24 })
    expect(
      matchEpisode({ season: 1, episode: 60 }, null, ONE_SEASON, SPLIT),
    ).toEqual({ season: 1, episode: 60 })
    expect(
      matchEpisode({ season: 0, episode: 9 }, null, ONE_SEASON, SPLIT),
    ).toEqual({ season: 0, episode: 9 })
  })

  it('prefers an air date match, exact before a day either side', () => {
    const episodes: AddonEpisode[] = [
      { season: 2, episode: 13, released: '2023-10-18' },
      { season: 2, episode: 14, released: '2023-10-25' },
      { season: 3, episode: 1, released: '2023-10-26' },
    ]
    expect(
      matchEpisode({ season: 1, episode: 38 }, '2023-10-19', [], episodes),
    ).toEqual({ season: 2, episode: 13 })
    expect(
      matchEpisode({ season: 1, episode: 38 }, '2023-10-26', [], episodes),
    ).toEqual({ season: 3, episode: 1 })
  })

  it('ignores an air date two episodes share', () => {
    const episodes: AddonEpisode[] = [
      { season: 1, episode: 1, released: '2022-02-18' },
      { season: 1, episode: 2, released: '2022-02-18' },
    ]
    expect(
      matchEpisode({ season: 1, episode: 2 }, '2022-02-18', [], episodes),
    ).toEqual({ season: 1, episode: 2 })
  })
})

describe('addonEpisodeNumber', () => {
  // Dhai Chaal: TMDB lists all five episodes on the day the season dropped, while Cinemeta
  // knows only the first.
  const DROP_DATE = '2026-11-27'
  const tmdb = {
    getSeason: async () => ({
      tmdbSeriesId: 342384,
      seasonNumber: 1,
      episodes: Array.from({ length: 5 }, (_, i) => ({
        tmdbId: 9000 + i,
        episodeNumber: i + 1,
        title: `Episode ${i + 1}`,
        overview: '',
        airDate: DROP_DATE,
        runtimeMinutes: null,
        stillPath: null,
      })),
    }),
  } as unknown as TmdbClient
  const addons = {
    getSeriesEpisodes: async () => [
      { season: 1, episode: 1, released: DROP_DATE },
    ],
  } as unknown as AddonClient
  const series = {
    tmdbId: 342384,
    imdbId: 'tt41496092',
    seasons: [season(1, 5)],
  }

  it('does not map a whole-season drop onto the one episode Cinemeta knows', async () => {
    await expect(
      addonEpisodeNumber(tmdb, addons, series, { season: 1, episode: 2 }),
    ).resolves.toEqual({ season: 1, episode: 2 })
    await expect(
      addonEpisodeNumber(tmdb, addons, series, { season: 1, episode: 5 }),
    ).resolves.toEqual({ season: 1, episode: 5 })
  })

  it('still finds the episode Cinemeta does know', async () => {
    await expect(
      addonEpisodeNumber(tmdb, addons, series, { season: 1, episode: 1 }),
    ).resolves.toEqual({ season: 1, episode: 1 })
  })

  it('still matches by air date when the TMDB date is the only one in its season', async () => {
    const weekly = {
      getSeason: async () => ({
        tmdbSeriesId: 1,
        seasonNumber: 1,
        episodes: [
          { episodeNumber: 1, airDate: '2023-10-12' },
          { episodeNumber: 2, airDate: '2023-10-19' },
        ],
      }),
    } as unknown as TmdbClient
    const split = {
      getSeriesEpisodes: async () => [
        { season: 2, episode: 13, released: '2023-10-18' },
        { season: 2, episode: 14, released: '2023-10-25' },
      ],
    } as unknown as AddonClient
    await expect(
      addonEpisodeNumber(
        weekly,
        split,
        { tmdbId: 1, imdbId: 'tt0000001', seasons: [season(1, 2)] },
        { season: 1, episode: 2 },
      ),
    ).resolves.toEqual({ season: 2, episode: 13 })
  })
})
