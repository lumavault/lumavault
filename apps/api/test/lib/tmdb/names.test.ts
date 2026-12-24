import { createTmdbClient, TmdbError } from '#/lib/tmdb/index.js'
import { describe, expect, it } from 'vitest'

function clientFor(status: number, body: unknown) {
  const calls: URL[] = []
  const client = createTmdbClient({
    apiKey: 'key',
    baseUrl: 'https://tmdb.test/3',
    maxRetries: 0,
    sleep: async () => {},
    fetch: (async (url: URL) => {
      calls.push(url)
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch,
  })
  return { client, calls }
}

// Both bodies are cut down from live TMDB responses, with the field names as TMDB sends them.
const philosophersStone = {
  id: 671,
  title: "Harry Potter and the Philosopher's Stone",
  original_title: "Harry Potter and the Philosopher's Stone",
  release_date: '2001-11-16',
  origin_country: ['GB'],
  alternative_titles: {
    titles: [
      {
        iso_3166_1: 'GR',
        title: 'O Chári Póter kai i Filosofikí Líthos',
        type: 'transliteration',
      },
      {
        iso_3166_1: 'US',
        title: "Harry Potter and the Sorcerer's Stone",
        type: '',
      },
      {
        iso_3166_1: 'FR',
        title: "Harry Potter à l'école des sorciers",
        type: '',
      },
      { iso_3166_1: 'CH', title: 'Harry Potter 1', type: 'short title' },
    ],
  },
}

const attackOnTitan = {
  id: 1429,
  name: 'Attack on Titan',
  original_name: '進撃の巨人',
  first_air_date: '2013-04-07',
  origin_country: ['JP'],
  alternative_titles: {
    results: [
      { iso_3166_1: 'JP', title: 'Shingeki no Kyojin', type: 'romaji' },
      { iso_3166_1: 'JP', title: 'SNK', type: 'initialism' },
      {
        iso_3166_1: 'US',
        title: 'Attack on Titan: The Final Season',
        type: 'season 4 title',
      },
    ],
  },
  seasons: [
    {
      season_number: 0,
      name: 'Specials',
      episode_count: 37,
      air_date: '2013-07-07',
    },
    {
      season_number: 1,
      name: 'Season 1',
      episode_count: 25,
      air_date: '2013-04-07',
    },
    {
      season_number: 4,
      name: 'The Final Season',
      episode_count: 28,
      air_date: '2020-12-07',
    },
  ],
}

describe('getMovieNames', () => {
  it('returns the US name of a film known by another name elsewhere, in one request', async () => {
    const { client, calls } = clientFor(200, philosophersStone)

    expect(await client.getMovieNames(671)).toEqual({
      tmdbId: 671,
      title: "Harry Potter and the Philosopher's Stone",
      releaseYear: 2001,
      originalTitle: "Harry Potter and the Philosopher's Stone",
      alternativeTitles: [
        { title: 'O Chári Póter kai i Filosofikí Líthos', country: 'GR' },
        { title: "Harry Potter and the Sorcerer's Stone", country: 'US' },
        { title: "Harry Potter à l'école des sorciers", country: 'FR' },
        { title: 'Harry Potter 1', country: 'CH' },
      ],
      originCountries: ['GB'],
      seasons: [],
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.pathname).toBe('/3/movie/671')
    expect(calls[0]?.searchParams.get('append_to_response')).toBe(
      'alternative_titles',
    )
  })

  it('returns empty lists and no original title when TMDB has none', async () => {
    const { client } = clientFor(200, { id: 603, title: 'The Matrix' })

    expect(await client.getMovieNames(603)).toEqual({
      tmdbId: 603,
      title: 'The Matrix',
      releaseYear: null,
      originalTitle: null,
      alternativeTitles: [],
      originCountries: [],
      seasons: [],
    })
  })

  it('reads malformed extras as empty and skips entries with no name or country', async () => {
    const { client } = clientFor(200, {
      id: 603,
      title: 'The Matrix',
      release_date: '1999-03-31',
      original_title: '   ',
      origin_country: ['us', 7, 'USA', ''],
      alternative_titles: {
        titles: [
          { iso_3166_1: 'gb', title: '  Matrix  ' },
          { iso_3166_1: 'US', title: '   ' },
          { iso_3166_1: '', title: 'The Matrix 1' },
          { title: 'No country' },
          'not an entry',
        ],
      },
    })

    expect(await client.getMovieNames(603)).toMatchObject({
      originalTitle: null,
      alternativeTitles: [{ title: 'Matrix', country: 'GB' }],
      originCountries: ['US'],
    })

    const broken = clientFor(200, {
      id: 603,
      title: 'The Matrix',
      origin_country: 'US',
      alternative_titles: 'none',
    })
    expect(await broken.client.getMovieNames(603)).toMatchObject({
      alternativeTitles: [],
      originCountries: [],
    })
  })

  it('returns null for a movie TMDB does not know and for invalid IDs', async () => {
    const { client, calls } = clientFor(404, { status_code: 34 })

    expect(await client.getMovieNames(999999)).toBeNull()
    expect(calls).toHaveLength(1)

    expect(await client.getMovieNames(0)).toBeNull()
    expect(await client.getMovieNames(1.5)).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('fails as unavailable when the response has no title', async () => {
    const { client } = clientFor(200, { id: 603 })

    await expect(client.getMovieNames(603)).rejects.toMatchObject({
      reason: 'unavailable',
    })
    await expect(client.getMovieNames(603)).rejects.toBeInstanceOf(TmdbError)
  })
})

describe('getSeriesNames', () => {
  it('returns the original title, the romanized Japanese name, the origin country and the seasons in one request', async () => {
    const { client, calls } = clientFor(200, attackOnTitan)

    expect(await client.getSeriesNames(1429)).toEqual({
      tmdbId: 1429,
      title: 'Attack on Titan',
      releaseYear: 2013,
      originalTitle: '進撃の巨人',
      alternativeTitles: [
        { title: 'Shingeki no Kyojin', country: 'JP' },
        { title: 'SNK', country: 'JP' },
        { title: 'Attack on Titan: The Final Season', country: 'US' },
      ],
      originCountries: ['JP'],
      seasons: [
        {
          seasonNumber: 0,
          name: 'Specials',
          episodeCount: 37,
          airDate: '2013-07-07',
        },
        {
          seasonNumber: 1,
          name: 'Season 1',
          episodeCount: 25,
          airDate: '2013-04-07',
        },
        {
          seasonNumber: 4,
          name: 'The Final Season',
          episodeCount: 28,
          airDate: '2020-12-07',
        },
      ],
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.pathname).toBe('/3/tv/1429')
    expect(calls[0]?.searchParams.get('append_to_response')).toBe(
      'alternative_titles',
    )
  })

  it('returns empty lists when TMDB has no other names, countries or seasons', async () => {
    const { client } = clientFor(200, { id: 1396, name: 'Breaking Bad' })

    expect(await client.getSeriesNames(1396)).toEqual({
      tmdbId: 1396,
      title: 'Breaking Bad',
      releaseYear: null,
      originalTitle: null,
      alternativeTitles: [],
      originCountries: [],
      seasons: [],
    })
  })

  it('does not read the movie field for alternative titles', async () => {
    const { client } = clientFor(200, {
      id: 1396,
      name: 'Breaking Bad',
      alternative_titles: { titles: [{ iso_3166_1: 'US', title: 'BB' }] },
    })

    expect(await client.getSeriesNames(1396)).toMatchObject({
      alternativeTitles: [],
    })
  })

  it('returns null for a series TMDB does not know and for invalid IDs', async () => {
    const { client, calls } = clientFor(404, { status_code: 34 })

    expect(await client.getSeriesNames(999999)).toBeNull()
    expect(await client.getSeriesNames(-1)).toBeNull()
    expect(calls).toHaveLength(1)
  })
})

describe('names lookups without an API key', () => {
  it('reports not_configured without sending a request', async () => {
    const calls: URL[] = []
    const client = createTmdbClient({
      fetch: (async (url: URL) => {
        calls.push(url)
        return new Response('{}')
      }) as unknown as typeof fetch,
    })

    await expect(client.getMovieNames(671)).rejects.toMatchObject({
      reason: 'not_configured',
    })
    await expect(client.getSeriesNames(1429)).rejects.toMatchObject({
      reason: 'not_configured',
    })
    expect(calls).toHaveLength(0)
  })
})
