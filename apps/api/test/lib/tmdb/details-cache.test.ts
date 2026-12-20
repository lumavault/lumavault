import {
  createTitleDetailsCache,
  sharedTitleDetailsCache,
  TmdbError,
} from '#/lib/tmdb/index.js'
import { titleDetails } from '#test/support/cinema-details.js'
import { fakeTmdbClient } from '#test/support/tmdb.js'
import { describe, expect, it, vi } from 'vitest'

describe('title details cache', () => {
  it('reads with the original language and serves repeats from memory', async () => {
    const getMovieTitleDetails = vi.fn(async () => titleDetails())
    const tmdb = fakeTmdbClient({
      getMovieOriginalLanguage: async () => 'ja',
      getMovieTitleDetails,
    })
    const cache = createTitleDetailsCache(tmdb)

    expect(await cache.get('movie', 603)).toEqual(titleDetails())
    expect(await cache.get('movie', 603)).toEqual(titleDetails())

    expect(getMovieTitleDetails).toHaveBeenCalledTimes(1)
    expect(getMovieTitleDetails).toHaveBeenCalledWith(603, {
      originalLanguage: 'ja',
    })
  })

  it('keeps movies and series apart and caches an unknown title', async () => {
    const getSeriesTitleDetails = vi.fn(async () => null)
    const cache = createTitleDetailsCache(
      fakeTmdbClient({
        getMovieOriginalLanguage: async () => null,
        getMovieTitleDetails: async () => titleDetails(),
        getSeriesOriginalLanguage: async () => null,
        getSeriesTitleDetails,
      }),
    )

    expect(await cache.get('movie', 603)).not.toBeNull()
    expect(await cache.get('series', 603)).toBeNull()
    expect(await cache.get('series', 603)).toBeNull()
    expect(getSeriesTitleDetails).toHaveBeenCalledTimes(1)
  })

  it('does not cache a failure, and reads again once an entry expires', async () => {
    let now = 0
    const getMovieTitleDetails = vi
      .fn<() => Promise<ReturnType<typeof titleDetails>>>()
      .mockRejectedValueOnce(new TmdbError('unavailable', 'down'))
      .mockResolvedValue(titleDetails())
    const cache = createTitleDetailsCache(
      fakeTmdbClient({
        getMovieOriginalLanguage: async () => null,
        getMovieTitleDetails,
      }),
      { now: () => now },
    )

    await expect(cache.get('movie', 603)).rejects.toThrow(TmdbError)
    await cache.get('movie', 603)
    await cache.get('movie', 603)
    expect(getMovieTitleDetails).toHaveBeenCalledTimes(2)

    now = 10 * 60 * 1000
    await cache.get('movie', 603)
    expect(getMovieTitleDetails).toHaveBeenCalledTimes(3)
  })

  it('shares one fetch between overlapping reads of a title', async () => {
    const getMovieTitleDetails = vi.fn(async () => titleDetails())
    const cache = createTitleDetailsCache(
      fakeTmdbClient({
        getMovieOriginalLanguage: async () => null,
        getMovieTitleDetails,
      }),
    )

    await Promise.all([cache.get('movie', 603), cache.get('movie', 603)])

    expect(getMovieTitleDetails).toHaveBeenCalledTimes(1)
  })

  it('caches seasons by series and number, apart from title details', async () => {
    const getSeason = vi.fn(
      async (tmdbSeriesId: number, seasonNumber: number) =>
        seasonNumber === 9
          ? null
          : { tmdbSeriesId, seasonNumber, episodes: [] },
    )
    const cache = createTitleDetailsCache(fakeTmdbClient({ getSeason }))

    expect(await cache.getSeason(1396, 0)).toMatchObject({ seasonNumber: 0 })
    expect(await cache.getSeason(1396, 0)).toMatchObject({ seasonNumber: 0 })
    expect(await cache.getSeason(1396, 1)).toMatchObject({ seasonNumber: 1 })
    expect(await cache.getSeason(1396, 9)).toBeNull()
    expect(await cache.getSeason(1396, 9)).toBeNull()

    expect(getSeason).toHaveBeenCalledTimes(3)
  })

  it('shares one cache per client', () => {
    const tmdb = fakeTmdbClient()
    expect(sharedTitleDetailsCache(tmdb)).toBe(sharedTitleDetailsCache(tmdb))
    expect(sharedTitleDetailsCache(fakeTmdbClient())).not.toBe(
      sharedTitleDetailsCache(tmdb),
    )
  })
})
