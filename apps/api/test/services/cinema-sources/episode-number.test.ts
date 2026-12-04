import type { AddonEpisode } from '#/lib/addons/index.js'
import type { TmdbSeasonSummary } from '#/lib/tmdb/index.js'
import { matchEpisode } from '#/services/cinema-sources/episode-number.js'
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
