import { createClient, type Client } from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CatalogKind,
  CinemaService,
  CrewRole,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { verifyTicket } from '#/auth/tickets.js'
import { updateMovieDetails } from '#/data/cinema/movie/update-movie-details.js'
import { updateSeriesDetails } from '#/data/cinema/series/update-series-details.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaGenres, cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { CINEMA_CATALOG_IMAGE_PATH, RPC_PREFIX } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import { titleDetails } from '#test/support/cinema-details.js'
import { cinemaSeed } from '#test/support/cinema.js'
import { createTestContext, type TestUser } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-12-01T00:00:00Z')

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser

const {
  makeUserInHousehold,
  claimObject,
  insertMovie,
  insertSeries,
  insertEpisode,
  attachFile,
} = cinemaSeed(() => ctx)

function cinemaClient(headers: Headers): Client<typeof CinemaService> {
  return createClient(
    CinemaService,
    createConnectTransport({
      baseUrl: `http://api.test${RPC_PREFIX}`,
      fetch: async (input, init) => app.request(new Request(input, init)),
      interceptors: [
        (next) => (req) => {
          headers.forEach((value, key) => req.header.set(key, value))
          return next(req)
        },
      ],
    }),
  )
}

function expectSignedStreamUrl(url: string, objectId: string): void {
  const parsed = new URL(url)
  expect(parsed.origin).toBe(ctx.config.gatewayUrl)
  expect(parsed.pathname).toBe(`/v1/stream/${objectId}`)
  const claims = verifyTicket(
    ctx.config.ticketSecret,
    parsed.searchParams.get('token')!,
  )
  expect(claims).toMatchObject({ kind: 'rd', objectId })
}

function expectProxyUrl(url: string, slot: string, file: string): void {
  const parsed = new URL(url)
  expect(`${parsed.origin}${parsed.pathname}`).toBe(
    `${ctx.config.apiUrl}${CINEMA_CATALOG_IMAGE_PATH}/${slot}/${file}`,
  )
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    typeof v === 'bigint' ? v.toString() : v,
  )
}

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())
  alice = await makeUserInHousehold('alice@example.com', 'Alice Home', [
    'cinema',
  ])
})

beforeEach(async () => {
  await ctx.db.delete(cinemaMediaFiles)
  await ctx.db.delete(cinemaEpisodes)
  await ctx.db.delete(cinemaSeries)
  await ctx.db.delete(cinemaMovies)
  await ctx.db.delete(cinemaPeople)
  await ctx.db.delete(cinemaGenres)
  await ctx.db.delete(iamObjectClaims)
})

afterAll(async () => {
  await database.drop()
})

describe('GetMovie title details', () => {
  it('returns genres, cast, crew, trailers and similar titles with signed links only', async () => {
    const movie = await insertMovie({ tmdbId: 603, title: 'The Matrix' })
    await attachFile({ movieId: movie.id })
    // Similar movie 604 is playable; similar series 1399 is in the library but evicted.
    // A library title shows its stored art, so only its active poster is signed.
    const reloadedPoster = await claimObject()
    const reloaded = await insertMovie({
      tmdbId: 604,
      title: 'Reloaded',
      posterObjectId: reloadedPoster,
      backdropObjectId: await claimObject({ releasedAt: new Date() }),
    })
    await attachFile({ movieId: reloaded.id })
    await insertSeries({ tmdbId: 1399, title: 'Some Series' })
    await updateMovieDetails(
      ctx.db,
      movie.id,
      titleDetails({
        cast: [
          {
            tmdbId: 6384,
            name: 'Keanu Reeves',
            profilePath: '/tmdb-keanu.jpg',
            character: 'Neo',
          },
          {
            tmdbId: 2975,
            name: 'Laurence Fishburne',
            profilePath: '/tmdb-laurence.jpg',
            character: '',
          },
        ],
      }),
      NOW,
    )
    const photo = await claimObject()
    const releasedPhoto = await claimObject({ releasedAt: new Date() })
    await ctx.db
      .update(cinemaPeople)
      .set({ photoObjectId: photo })
      .where(eq(cinemaPeople.tmdbId, 6384))
    await ctx.db
      .update(cinemaPeople)
      .set({ photoObjectId: releasedPhoto })
      .where(eq(cinemaPeople.tmdbId, 2975))

    const res = await cinemaClient(alice.headers).getMovie({
      movieId: movie.id,
    })

    expect(res.genres.map((g) => g.name)).toEqual(['Action', 'Science Fiction'])
    expect(res.cast.map((c) => [c.person!.name, c.character])).toEqual([
      ['Keanu Reeves', 'Neo'],
      ['Laurence Fishburne', ''],
    ])
    expectSignedStreamUrl(res.cast[0]!.person!.photoUrl, photo)
    expect(res.cast[1]!.person!.photoUrl).toBe('')
    expect(res.crew.map((c) => [c.person!.name, c.role])).toEqual([
      ['Lana Wachowski', CrewRole.DIRECTOR],
    ])
    expect(res.crew[0]!.person!.photoUrl).toBe('')
    expect(
      res.trailers.map((t) => ({ youtubeKey: t.youtubeKey, name: t.name })),
    ).toEqual([
      { youtubeKey: 'vKQi3bBA1y8', name: 'Official Trailer' },
      { youtubeKey: 'm8e-FF8MsqU', name: 'Teaser' },
    ])

    const [similarMovie, similarSeries] = res.similarTitles
    expect(similarMovie).toMatchObject({
      tmdbId: 604,
      kind: CatalogKind.MOVIE,
      title: 'The Matrix Reloaded',
      overview: 'Neo returns.',
      releaseYear: 2003,
      inLibrary: true,
      libraryId: reloaded.id,
      backdropUrl: '',
    })
    expectSignedStreamUrl(similarMovie!.posterUrl, reloadedPoster)
    expect(similarSeries).toMatchObject({
      tmdbId: 1399,
      kind: CatalogKind.SERIES,
      releaseYear: 0,
      inLibrary: false,
      libraryId: '',
      posterUrl: '',
    })
    expectProxyUrl(similarSeries!.backdropUrl, 'backdrop', 'b.jpg')

    const body = serialize(res)
    expect(body).not.toContain('tmdb.org')
    expect(body).not.toContain('themoviedb')
    expect(body).not.toContain('tmdb-keanu')
    expect(body).not.toContain('tmdb-laurence')
  })

  it('returns empty details and no error for a title never fetched', async () => {
    const movie = await insertMovie()
    await attachFile({ movieId: movie.id })

    const res = await cinemaClient(alice.headers).getMovie({
      movieId: movie.id,
    })

    expect(res.movie?.id).toBe(movie.id)
    expect(res.genres).toEqual([])
    expect(res.cast).toEqual([])
    expect(res.crew).toEqual([])
    expect(res.trailers).toEqual([])
    expect(res.similarTitles).toEqual([])
  })

  it('returns details for an evicted movie', async () => {
    const movie = await insertMovie({ tmdbId: 603 })
    await updateMovieDetails(ctx.db, movie.id, titleDetails(), NOW)

    const res = await cinemaClient(alice.headers).getMovie({
      movieId: movie.id,
    })

    expect(res.movie?.available).toBe(false)
    expect(res.genres).toHaveLength(2)
    expect(res.cast).toHaveLength(2)
    expect(res.trailers).toHaveLength(2)
    expect(res.similarTitles).toHaveLength(2)
  })
})

describe('GetSeries title details', () => {
  it('returns creators as crew and marks a playable similar series, even when evicted', async () => {
    const series = await insertSeries({ tmdbId: 1400, title: 'Evicted' })
    await insertEpisode(series.id)
    const similar = await insertSeries({ tmdbId: 1399, title: 'Playable' })
    const ep = await insertEpisode(similar.id)
    await attachFile({ episodeId: ep.id })
    await updateSeriesDetails(ctx.db, series.id, titleDetails(), NOW)

    const res = await cinemaClient(alice.headers).getSeries({
      seriesId: series.id,
    })

    expect(res.genres.map((g) => g.name)).toEqual(['Action', 'Science Fiction'])
    expect(res.cast).toHaveLength(2)
    expect(res.crew.map((c) => [c.person!.name, c.role])).toEqual([
      ['Lana Wachowski', CrewRole.CREATOR],
    ])
    expect(res.trailers).toHaveLength(2)
    expect(res.similarTitles[0]).toMatchObject({ tmdbId: 604, libraryId: '' })
    expect(res.similarTitles[1]).toMatchObject({
      tmdbId: 1399,
      inLibrary: true,
      libraryId: similar.id,
    })
    expect(serialize(res)).not.toContain('tmdb.org')
  })

  it('returns empty details and no error for a series never fetched', async () => {
    const series = await insertSeries()
    const ep = await insertEpisode(series.id)
    await attachFile({ episodeId: ep.id })

    const res = await cinemaClient(alice.headers).getSeries({
      seriesId: series.id,
    })

    expect(res.series?.id).toBe(series.id)
    expect(res.genres).toEqual([])
    expect(res.cast).toEqual([])
    expect(res.crew).toEqual([])
    expect(res.trailers).toEqual([])
    expect(res.similarTitles).toEqual([])
  })
})
