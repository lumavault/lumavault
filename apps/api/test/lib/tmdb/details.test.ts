import { createTmdbClient, TmdbError } from '#/lib/tmdb/index.js'
import { describe, expect, it } from 'vitest'

interface Call {
  url: URL
}

function clientFor(status: number, body: unknown, maxRetries = 0) {
  const calls: Call[] = []
  const client = createTmdbClient({
    apiKey: 'key',
    baseUrl: 'https://tmdb.test/3',
    maxRetries,
    sleep: async () => {},
    fetch: (async (url: URL) => {
      calls.push({ url })
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch,
  })
  return { client, calls }
}

function similar(ids: number[], from: 'movie' | 'tv' = 'movie') {
  return {
    results: ids.map((id) =>
      from === 'movie'
        ? {
            id,
            title: `M${id}`,
            overview: `o${id}`,
            release_date: '2001-05-04',
            poster_path: `/p${id}.jpg`,
            backdrop_path: `/b${id}.jpg`,
          }
        : {
            id,
            name: `S${id}`,
            first_air_date: '2010-01-01',
            poster_path: `/p${id}.jpg`,
          },
    ),
  }
}

const fullMovie = {
  id: 603,
  title: 'The Matrix',
  vote_average: 8.2,
  vote_count: 25000,
  genres: [
    { id: 28, name: 'Action' },
    { id: 878, name: 'Science Fiction' },
  ],
  release_dates: {
    results: [
      {
        iso_3166_1: 'GB',
        release_dates: [{ certification: '15', type: 3 }],
      },
      {
        iso_3166_1: 'US',
        release_dates: [
          { certification: '', type: 1 },
          { certification: 'NR', type: 5 },
          { certification: 'R', type: 3 },
        ],
      },
    ],
  },
  credits: {
    cast: [
      ...Array.from({ length: 14 }, (_, i) => ({
        id: 100 + i,
        name: `Actor ${i}`,
        character: `Role ${i}`,
        order: 13 - i,
        profile_path: i === 0 ? null : `/a${i}.jpg`,
      })),
    ],
    crew: [
      { id: 1, name: 'Lana', job: 'Director', profile_path: '/lana.jpg' },
      { id: 2, name: 'Lilly', job: 'Director', profile_path: null },
      { id: 3, name: 'Joel', job: 'Producer', profile_path: '/joel.jpg' },
    ],
  },
  videos: {
    results: [
      {
        key: 'old',
        name: 'Old',
        site: 'YouTube',
        type: 'Trailer',
        official: true,
        published_at: '2020-01-01T00:00:00.000Z',
      },
      {
        key: 'new',
        name: 'New',
        site: 'YouTube',
        type: 'Trailer',
        official: true,
        published_at: '2023-01-01T00:00:00.000Z',
      },
      {
        key: 'mid',
        name: 'Mid',
        site: 'YouTube',
        type: 'Trailer',
        official: true,
        published_at: '2021-01-01T00:00:00.000Z',
      },
      {
        key: 'oldest',
        name: 'Oldest',
        site: 'YouTube',
        type: 'Trailer',
        official: true,
        published_at: '2019-01-01T00:00:00.000Z',
      },
      {
        key: 'fan',
        name: 'Fan',
        site: 'YouTube',
        type: 'Trailer',
        official: false,
        published_at: '2024-01-01T00:00:00.000Z',
      },
      {
        key: 'vimeo',
        name: 'V',
        site: 'Vimeo',
        type: 'Trailer',
        official: true,
        published_at: '2024-01-01T00:00:00.000Z',
      },
      {
        key: 'tease',
        name: 'Tease',
        site: 'YouTube',
        type: 'Teaser',
        official: true,
        published_at: '2018-01-01T00:00:00.000Z',
      },
    ],
  },
  recommendations: similar([1, 2, 3]),
  similar: similar([3, 4, 5]),
}

describe('getMovieTitleDetails', () => {
  it('returns a full title from one request', async () => {
    const { client, calls } = clientFor(200, fullMovie)
    const details = await client.getMovieTitleDetails(603, {
      originalLanguage: 'fr',
    })

    expect(calls).toHaveLength(1)
    const url = calls[0]!.url
    expect(url.pathname).toBe('/3/movie/603')
    expect(url.searchParams.get('append_to_response')).toBe(
      'credits,release_dates,videos,recommendations,similar',
    )
    expect(url.searchParams.get('include_video_language')).toBe('en,fr')

    expect(details).not.toBeNull()
    expect(details!.genres).toEqual([
      { tmdbId: 28, name: 'Action' },
      { tmdbId: 878, name: 'Science Fiction' },
    ])
    expect(details!.ageRating).toBe('R')
    expect(details!.score).toBe(8.2)
    expect(details!.crew).toEqual([
      { tmdbId: 1, name: 'Lana', profilePath: '/lana.jpg' },
      { tmdbId: 2, name: 'Lilly', profilePath: null },
    ])
    expect(details!.trailers).toEqual([
      { key: 'new', name: 'New' },
      { key: 'mid', name: 'Mid' },
      { key: 'old', name: 'Old' },
    ])
    expect(details!.similar.map((s) => s.tmdbId)).toEqual([1, 2, 3, 4, 5])
    expect(details!.similar[0]).toEqual({
      tmdbId: 1,
      kind: 'movie',
      title: 'M1',
      overview: 'o1',
      releaseYear: 2001,
      posterPath: '/p1.jpg',
      backdropPath: '/b1.jpg',
    })
  })

  it('keeps the first 12 billed cast members with characters', async () => {
    const { client } = clientFor(200, fullMovie)
    const details = await client.getMovieTitleDetails(603)
    expect(details!.cast).toHaveLength(12)
    // order 0 is Actor 13, billed first
    expect(details!.cast[0]).toEqual({
      tmdbId: 113,
      name: 'Actor 13',
      character: 'Role 13',
      profilePath: '/a13.jpg',
    })
  })

  it('keeps billing order when cast entries lack an order', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: 'x',
      credits: {
        cast: [
          { id: 1, name: 'A', order: 2 },
          { id: 2, name: 'B' },
          { id: 3, name: 'C' },
          { id: 4, name: 'D', order: 0 },
        ],
      },
    })
    const names = (await client.getMovieTitleDetails(7))!.cast.map(
      (c) => c.name,
    )
    expect(names).toEqual(['D', 'A', 'B', 'C'])
  })

  it('asks for English videos only without an original language', async () => {
    const { client, calls } = clientFor(200, fullMovie)
    await client.getMovieTitleDetails(603, { originalLanguage: 'en' })
    expect(calls[0]!.url.searchParams.get('include_video_language')).toBe('en')
  })

  it('returns empty parts for a bare title', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: 'Bare',
      vote_average: 0,
      vote_count: 0,
      release_dates: {
        results: [
          { iso_3166_1: 'US', release_dates: [{ certification: '', type: 3 }] },
        ],
      },
      credits: { cast: [], crew: [] },
      videos: { results: [] },
    })
    expect(await client.getMovieTitleDetails(7)).toEqual({
      tmdbId: 7,
      title: 'Bare',
      overview: '',
      releaseYear: null,
      posterPath: null,
      backdropPath: null,
      genres: [],
      ageRating: null,
      score: null,
      cast: [],
      crew: [],
      trailers: [],
      similar: [],
      seasons: [],
    })
  })

  it('falls back to any US certification when none is theatrical', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: 'x',
      release_dates: {
        results: [
          {
            iso_3166_1: 'US',
            release_dates: [{ certification: 'PG', type: 4 }],
          },
        ],
      },
    })
    expect((await client.getMovieTitleDetails(7))!.ageRating).toBe('PG')
  })

  it('uses teasers only when there is no trailer', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: 'x',
      videos: {
        results: [
          {
            key: 'a',
            name: 'A',
            site: 'YouTube',
            type: 'Teaser',
            official: true,
            published_at: '2020-01-01',
          },
          {
            key: 'b',
            name: 'B',
            site: 'YouTube',
            type: 'Teaser',
            official: true,
            published_at: '2022-01-01',
          },
          {
            key: 'c',
            name: 'C',
            site: 'YouTube',
            type: 'Clip',
            official: true,
          },
        ],
      },
    })
    expect((await client.getMovieTitleDetails(7))!.trailers).toEqual([
      { key: 'b', name: 'B' },
      { key: 'a', name: 'A' },
    ])
  })

  it('drops malformed entries and sections instead of failing', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: 'x',
      vote_average: 'high',
      genres: [{ id: 'x' }, { id: 18, name: 'Drama' }],
      credits: 'oops',
      recommendations: { results: [{ nope: true }, ...similar([9]).results] },
    })
    const details = await client.getMovieTitleDetails(7)
    expect(details!.genres).toEqual([{ tmdbId: 18, name: 'Drama' }])
    expect(details!.cast).toEqual([])
    expect(details!.score).toBeNull()
    expect(details!.similar.map((s) => s.tmdbId)).toEqual([9])
  })

  it('tops similar titles up to 20 without duplicates', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: 'x',
      recommendations: similar([1, 2, 3, 4, 5]),
      similar: similar(Array.from({ length: 30 }, (_, i) => i + 3)),
    })
    const ids = (await client.getMovieTitleDetails(7))!.similar.map(
      (s) => s.tmdbId,
    )
    expect(ids).toHaveLength(20)
    expect(ids.slice(0, 6)).toEqual([1, 2, 3, 4, 5, 6])
    expect(new Set(ids).size).toBe(20)
  })

  it('does not top up when recommendations already fill 20', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: 'x',
      recommendations: similar(Array.from({ length: 25 }, (_, i) => i + 1)),
      similar: similar([100]),
    })
    const ids = (await client.getMovieTitleDetails(7))!.similar.map(
      (s) => s.tmdbId,
    )
    expect(ids).toEqual(Array.from({ length: 20 }, (_, i) => i + 1))
  })

  it('returns null on 404', async () => {
    const { client } = clientFor(404, { status_code: 34 })
    expect(await client.getMovieTitleDetails(1)).toBeNull()
  })

  it('maps a rate-limit answer to rate_limited', async () => {
    const { client } = clientFor(429, {})
    await expect(client.getMovieTitleDetails(1)).rejects.toMatchObject({
      reason: 'rate_limited',
    })
  })

  it('reports not_configured without a key and skips invalid IDs', async () => {
    const noKey = createTmdbClient({ apiKey: '' })
    await expect(noKey.getMovieTitleDetails(1)).rejects.toBeInstanceOf(
      TmdbError,
    )
    const { client, calls } = clientFor(200, fullMovie)
    expect(await client.getMovieTitleDetails(0)).toBeNull()
    expect(calls).toHaveLength(0)
  })
})

const fullSeries = {
  id: 1396,
  name: 'Breaking Bad',
  vote_average: 8.9,
  vote_count: 15000,
  seasons: [
    { season_number: 0, name: 'Specials', episode_count: 2, air_date: null },
    {
      season_number: 1,
      name: 'Season 1',
      episode_count: 7,
      air_date: '2008-01-20',
    },
    { name: 'No number' },
  ],
  genres: [
    { id: 18, name: 'Drama' },
    { id: 10759, name: 'Action & Adventure' },
    { id: 10765, name: 'Sci-Fi & Fantasy' },
    { id: 10768, name: 'War & Politics' },
    { id: 10762, name: 'Kids' },
    { id: 28, name: 'Action' },
  ],
  created_by: [
    { id: 66633, name: 'Vince Gilligan', profile_path: '/vg.jpg' },
    { id: 66633, name: 'Vince Gilligan', profile_path: '/vg.jpg' },
  ],
  content_ratings: {
    results: [
      { iso_3166_1: 'DE', rating: '16' },
      { iso_3166_1: 'US', rating: 'TV-MA' },
    ],
  },
  aggregate_credits: {
    cast: [
      {
        id: 1,
        name: 'Guest',
        order: 0,
        total_episode_count: 2,
        roles: [{ character: 'Cameo', episode_count: 2 }],
      },
      {
        id: 2,
        name: 'Lead',
        order: 5,
        total_episode_count: 62,
        profile_path: '/lead.jpg',
        roles: [
          { character: 'Young Walt', episode_count: 4 },
          { character: 'Walter White', episode_count: 58 },
        ],
      },
      { id: 3, name: 'No Roles', order: 6, total_episode_count: 10, roles: [] },
    ],
  },
  videos: { results: [] },
  recommendations: similar([11, 12], 'tv'),
  similar: similar([12, 13], 'tv'),
}

describe('getSeriesTitleDetails', () => {
  it('returns a full series from one request', async () => {
    const { client, calls } = clientFor(200, fullSeries)
    const details = await client.getSeriesTitleDetails(1396, {
      originalLanguage: 'ja',
    })
    expect(calls).toHaveLength(1)
    const url = calls[0]!.url
    expect(url.pathname).toBe('/3/tv/1396')
    expect(url.searchParams.get('append_to_response')).toBe(
      'aggregate_credits,content_ratings,videos,recommendations,similar',
    )
    expect(url.searchParams.get('include_video_language')).toBe('en,ja')
    expect(details!.ageRating).toBe('TV-MA')
    expect(details!.score).toBe(8.9)
    expect(details!.crew).toEqual([
      { tmdbId: 66633, name: 'Vince Gilligan', profilePath: '/vg.jpg' },
    ])
    expect(details!.similar.map((s) => [s.tmdbId, s.kind, s.title])).toEqual([
      [11, 'series', 'S11'],
      [12, 'series', 'S12'],
      [13, 'series', 'S13'],
    ])
    expect(details!.similar[0]!.releaseYear).toBe(2010)
    expect(details!.similar[0]!.backdropPath).toBeNull()
    // A malformed season is dropped and the rest keep specials.
    expect(details!.seasons).toEqual([
      { seasonNumber: 0, name: 'Specials', episodeCount: 2, airDate: null },
      {
        seasonNumber: 1,
        name: 'Season 1',
        episodeCount: 7,
        airDate: '2008-01-20',
      },
    ])
  })

  it('maps series genres onto movie genres', async () => {
    const { client } = clientFor(200, fullSeries)
    const details = await client.getSeriesTitleDetails(1396)
    expect(details!.genres).toEqual([
      { tmdbId: 18, name: 'Drama' },
      { tmdbId: 28, name: 'Action' },
      { tmdbId: 12, name: 'Adventure' },
      { tmdbId: 878, name: 'Science Fiction' },
      { tmdbId: 14, name: 'Fantasy' },
      { tmdbId: 10752, name: 'War' },
      { tmdbId: 10762, name: 'Kids' },
    ])
  })

  it('orders cast by episode count and shows the most-played character', async () => {
    const { client } = clientFor(200, fullSeries)
    const details = await client.getSeriesTitleDetails(1396)
    expect(details!.cast).toEqual([
      {
        tmdbId: 2,
        name: 'Lead',
        character: 'Walter White',
        profilePath: '/lead.jpg',
      },
      { tmdbId: 3, name: 'No Roles', character: '', profilePath: null },
      { tmdbId: 1, name: 'Guest', character: 'Cameo', profilePath: null },
    ])
  })

  it('returns empty parts for a bare series', async () => {
    const { client } = clientFor(200, { id: 5, name: 'Bare', vote_count: 0 })
    expect(await client.getSeriesTitleDetails(5)).toEqual({
      tmdbId: 5,
      title: 'Bare',
      overview: '',
      releaseYear: null,
      posterPath: null,
      backdropPath: null,
      genres: [],
      ageRating: null,
      score: null,
      cast: [],
      crew: [],
      trailers: [],
      similar: [],
      seasons: [],
    })
  })

  it('returns null on 404 and throws rate_limited on 429', async () => {
    expect(await clientFor(404, {}).client.getSeriesTitleDetails(1)).toBeNull()
    await expect(
      clientFor(429, {}).client.getSeriesTitleDetails(1),
    ).rejects.toMatchObject({ reason: 'rate_limited' })
  })

  it('maps a server error to unavailable', async () => {
    await expect(
      clientFor(500, {}).client.getSeriesTitleDetails(1),
    ).rejects.toMatchObject({ reason: 'unavailable' })
  })
})

describe('title details basics', () => {
  it('reads a movie title, overview, year and art', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: ' Bare ',
      overview: 'About it.',
      release_date: '1999-03-31',
      poster_path: '/p.jpg',
      backdrop_path: '//evil.example/b.jpg',
    })
    expect(await client.getMovieTitleDetails(7)).toMatchObject({
      title: 'Bare',
      overview: 'About it.',
      releaseYear: 1999,
      posterPath: '/p.jpg',
      backdropPath: null,
    })
  })

  it('reads a series name and first air year', async () => {
    const { client } = clientFor(200, {
      id: 8,
      name: 'Show',
      first_air_date: '2008-01-20',
    })
    expect(await client.getSeriesTitleDetails(8)).toMatchObject({
      title: 'Show',
      overview: '',
      releaseYear: 2008,
      posterPath: null,
    })
  })

  it('keeps the rest of a title whose basics are malformed', async () => {
    const { client } = clientFor(200, {
      id: 7,
      title: 42,
      overview: ['x'],
      genres: [{ id: 28, name: 'Action' }],
    })
    const details = await client.getMovieTitleDetails(7)
    expect(details).toMatchObject({ title: '', overview: '' })
    expect(details!.genres).toEqual([{ tmdbId: 28, name: 'Action' }])
  })
})
