import type { MessageInitShape } from '@bufbuild/protobuf'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import {
  CatalogKind,
  CinemaService,
  CrewRole,
  TitleState,
  type GetTitleRequestSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { verifyTicket } from '#/auth/tickets.js'
import { updateMovieDetails } from '#/data/cinema/movie/update-movie-details.js'
import { updateSeriesDetails } from '#/data/cinema/series/update-series-details.js'
import { createSource } from '#/data/cinema/source/create-source.js'
import { recordUncheckedTitles } from '#/data/cinema/title-availability/create-title-availability.js'
import { updateTitleAvailability } from '#/data/cinema/title-availability/update-title-availability.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import { cinemaGenres, cinemaPeople } from '#/db/schemas/cinema/discovery.js'
import {
  cinemaDownloadJobs,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'
import { cinemaSources } from '#/db/schemas/cinema/sources.js'
import { cinemaTitleAvailability } from '#/db/schemas/cinema/title-availability.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import { TmdbError, type TmdbTitleDetails } from '#/lib/tmdb/index.js'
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
import { fakeTmdbClient } from '#test/support/tmdb.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const NOW = new Date('2026-12-01T00:00:00Z')

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser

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

type GetTitleRequestInit = MessageInitShape<typeof GetTitleRequestSchema>

type JobStatus = (typeof cinemaDownloadJobs.$inferInsert)['status']

// A download job for a movie or episode with one request on it from the given viewer.
async function requestTitle(
  user: TestUser,
  target:
    | { tmdbMovieId: number }
    | { tmdbSeriesId: number; seasonNumber: number; episodeNumber: number },
  status: JobStatus = 'queued',
): Promise<void> {
  const [job] = await ctx.db
    .insert(cinemaDownloadJobs)
    .values({ ...target, displayTitle: 'Title', priority: 'medium', status })
    .returning()
  await ctx.db
    .insert(cinemaRequests)
    .values({ userId: user.id, jobId: job!.id, priority: 'medium' })
}

async function codeOf(call: Promise<unknown>): Promise<Code | undefined> {
  try {
    await call
    return undefined
  } catch (err) {
    return ConnectError.from(err).code
  }
}

// What the fake TMDB knows, keyed by kind and TMDB ID, and whether it is down.
let tmdbTitles: Map<string, TmdbTitleDetails>
let tmdbDown: boolean

function fakeTmdb() {
  const details = (kind: string) => async (tmdbId: number) => {
    if (tmdbDown) {
      throw new TmdbError('unavailable', 'TMDB is down')
    }
    return tmdbTitles.get(`${kind}:${tmdbId}`) ?? null
  }
  return fakeTmdbClient({
    getMovieOriginalLanguage: async () => null,
    getSeriesOriginalLanguage: async () => null,
    getMovieTitleDetails: details('movie'),
    getSeriesTitleDetails: details('series'),
  })
}

type Provided = { kind: 'movie' | 'series'; tmdbId: number }

// Enables one source and marks these titles as ones a source can provide.
async function provide(...titles: Provided[]): Promise<void> {
  await enableSource()
  await recordUncheckedTitles(ctx.db, titles)
  await updateTitleAvailability(
    ctx.db,
    titles.map((title) => ({ title, answer: 'yes' as const, dueAt: NOW })),
    NOW,
  )
}

async function enableSource(): Promise<void> {
  const [existing] = await ctx.db.select().from(cinemaSources).limit(1)
  if (!existing) {
    await createSource(ctx.db, {
      manifestUrl: 'https://source.test/manifest.json',
      name: 'Test source',
    })
  }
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
  bob = await makeUserInHousehold('bob@example.com', 'Bob Home', ['cinema'])
})

beforeEach(async () => {
  tmdbTitles = new Map()
  tmdbDown = false
  // A fresh client each test also gives a fresh details cache.
  ctx.tmdb = fakeTmdb()
  await ctx.db.delete(cinemaRequests)
  await ctx.db.delete(cinemaTitleAvailability)
  await ctx.db.delete(cinemaSources)
  await ctx.db.delete(cinemaDownloadJobs)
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
    await provide({ kind: 'series', tmdbId: 1399 })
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
    await provide(
      { kind: 'movie', tmdbId: 604 },
      { kind: 'series', tmdbId: 1399 },
    )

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

describe('More like this availability', () => {
  async function libraryMovieWithSimilar(): Promise<string> {
    const movie = await insertMovie({ tmdbId: 603 })
    await attachFile({ movieId: movie.id })
    await updateMovieDetails(ctx.db, movie.id, titleDetails(), NOW)
    return movie.id
  }

  const similarIds = async (movieId: string) =>
    (await cinemaClient(alice.headers).getMovie({ movieId })).similarTitles.map(
      (s) => s.tmdbId,
    )

  it('keeps library titles and only the outside titles marked yes', async () => {
    const movieId = await libraryMovieWithSimilar()
    const similar = await insertMovie({ tmdbId: 604 })
    await attachFile({ movieId: similar.id })
    await enableSource()
    // Series 1399 is outside and unchecked.
    expect(await similarIds(movieId)).toEqual([604])

    await provide({ kind: 'series', tmdbId: 1399 })
    expect(await similarIds(movieId)).toEqual([604, 1399])

    await updateTitleAvailability(
      ctx.db,
      [
        {
          title: { kind: 'series', tmdbId: 1399 },
          answer: 'no',
          dueAt: NOW,
        },
      ],
      NOW,
    )
    expect(await similarIds(movieId)).toEqual([604])
  })

  it('lists only library titles when no source is enabled', async () => {
    const movieId = await libraryMovieWithSimilar()
    const similar = await insertMovie({ tmdbId: 604 })
    await attachFile({ movieId: similar.id })
    await provide({ kind: 'series', tmdbId: 1399 })
    await ctx.db.delete(cinemaSources)

    expect(await similarIds(movieId)).toEqual([604])
  })

  it('filters an outside page and records its unchecked titles for the sweep', async () => {
    const library = await insertMovie({ tmdbId: 603 })
    await attachFile({ movieId: library.id })
    const similar = (tmdbId: number, kind: 'movie' | 'series') => ({
      tmdbId,
      kind,
      title: `T${tmdbId}`,
      overview: '',
      releaseYear: null,
      posterPath: null,
      backdropPath: null,
    })
    tmdbTitles.set(
      'movie:900',
      titleDetails({
        tmdbId: 900,
        similar: [
          similar(603, 'movie'),
          similar(901, 'movie'),
          similar(902, 'movie'),
          similar(903, 'series'),
        ],
      }),
    )
    await provide({ kind: 'movie', tmdbId: 901 })
    await updateTitleAvailability(
      ctx.db,
      [
        {
          title: { kind: 'movie', tmdbId: 901 },
          answer: 'yes',
          dueAt: new Date('2027-01-01T00:00:00Z'),
        },
      ],
      NOW,
    )

    const res = await cinemaClient(alice.headers).getTitle({
      title: { case: 'tmdb', value: { kind: CatalogKind.MOVIE, tmdbId: 900 } },
    })

    expect(res.similarTitles.map((s) => s.tmdbId)).toEqual([603, 901])
    const rows = await ctx.db.select().from(cinemaTitleAvailability)
    expect(rows.map((r) => [r.kind, r.tmdbId, r.answer]).sort()).toEqual([
      ['movie', 901, 'yes'],
      ['movie', 902, 'unchecked'],
      ['series', 903, 'unchecked'],
    ])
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
    await provide({ kind: 'movie', tmdbId: 604 })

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

describe('GetTitle', () => {
  it('serves a playable movie by library ID and by TMDB ID with all its details', async () => {
    const movie = await insertMovie({ tmdbId: 603, title: 'The Matrix' })
    await attachFile({ movieId: movie.id })
    await updateMovieDetails(ctx.db, movie.id, titleDetails(), NOW)
    // An active request on a playable movie still shows Playable.
    await requestTitle(alice, { tmdbMovieId: 603 }, 'downloading')
    await provide(
      { kind: 'movie', tmdbId: 604 },
      { kind: 'series', tmdbId: 1399 },
    )
    const client = cinemaClient(alice.headers)

    const byId = await client.getTitle({
      title: {
        case: 'library',
        value: { target: { case: 'movieId', value: movie.id } },
      },
    })
    const byTmdb = await client.getTitle({
      title: { case: 'tmdb', value: { kind: CatalogKind.MOVIE, tmdbId: 603 } },
    })

    for (const res of [byId, byTmdb]) {
      expect(res.kind).toBe(CatalogKind.MOVIE)
      expect(res.tmdbId).toBe(603)
      expect(res.state).toBe(TitleState.PLAYABLE)
      expect(res.title.case).toBe('movie')
      expect(res.title.value).toMatchObject({
        id: movie.id,
        available: true,
      })
      expect(res.genres.map((g) => g.name)).toEqual([
        'Action',
        'Science Fiction',
      ])
      expect(res.cast).toHaveLength(2)
      expect(res.crew.map((c) => c.role)).toEqual([CrewRole.DIRECTOR])
      expect(res.trailers).toHaveLength(2)
      expect(res.similarTitles).toHaveLength(2)
      expect(serialize(res)).not.toContain('tmdb.org')
    }
  })

  it('marks an evicted movie Evicted, and Requested only for the viewer who asked', async () => {
    const movie = await insertMovie({ tmdbId: 700 })
    await requestTitle(bob, { tmdbMovieId: 700 })
    const request = {
      title: {
        case: 'tmdb' as const,
        value: { kind: CatalogKind.MOVIE, tmdbId: 700 },
      },
    }

    const before = await cinemaClient(alice.headers).getTitle(request)
    expect(before.state).toBe(TitleState.EVICTED)
    expect(before.title.value).toMatchObject({
      id: movie.id,
      available: false,
    })
    expect((await cinemaClient(bob.headers).getTitle(request)).state).toBe(
      TitleState.REQUESTED,
    )

    await requestTitle(alice, { tmdbMovieId: 700 }, 'unavailable')
    expect((await cinemaClient(alice.headers).getTitle(request)).state).toBe(
      TitleState.EVICTED,
    )
  })

  it('lists every stored episode of a series with its state', async () => {
    const series = await insertSeries({ tmdbId: 1399, title: 'Thrones' })
    const playable = await insertEpisode(series.id, {
      seasonNumber: 1,
      episodeNumber: 1,
    })
    await attachFile({ episodeId: playable.id })
    const requested = await insertEpisode(series.id, {
      seasonNumber: 1,
      episodeNumber: 2,
    })
    const evicted = await insertEpisode(series.id, {
      seasonNumber: 2,
      episodeNumber: 1,
    })
    await requestTitle(alice, {
      tmdbSeriesId: 1399,
      seasonNumber: 1,
      episodeNumber: 2,
    })
    await updateSeriesDetails(ctx.db, series.id, titleDetails(), NOW)

    const res = await cinemaClient(alice.headers).getTitle({
      title: {
        case: 'library',
        value: { target: { case: 'seriesId', value: series.id } },
      },
    })

    expect(res.kind).toBe(CatalogKind.SERIES)
    expect(res.tmdbId).toBe(1399)
    expect(res.state).toBe(TitleState.PLAYABLE)
    expect(res.crew.map((c) => c.role)).toEqual([CrewRole.CREATOR])
    if (res.title.case !== 'series') {
      throw new Error('expected a series')
    }
    const seasons = res.title.value.seasons
    expect(seasons.map((s) => s.seasonNumber)).toEqual([1, 2])
    expect(
      seasons.flatMap((s) => s.episodes.map((ep) => [ep.id, ep.state])),
    ).toEqual([
      [playable.id, TitleState.PLAYABLE],
      [requested.id, TitleState.REQUESTED],
      [evicted.id, TitleState.EVICTED],
    ])
  })

  it('lists every TMDB season of a library series, and none when TMDB is down', async () => {
    const series = await insertSeries({ tmdbId: 1399 })
    await insertEpisode(series.id, { seasonNumber: 1, episodeNumber: 1 })
    tmdbTitles.set(
      'series:1399',
      titleDetails({
        tmdbId: 1399,
        seasons: [
          {
            seasonNumber: 2,
            name: 'Season 2',
            episodeCount: 10,
            airDate: null,
          },
          {
            seasonNumber: 0,
            name: 'Specials',
            episodeCount: 3,
            airDate: '2010-01-01',
          },
          {
            seasonNumber: 1,
            name: 'Season 1',
            episodeCount: 10,
            airDate: null,
          },
        ],
      }),
    )
    const request = {
      title: {
        case: 'tmdb' as const,
        value: { kind: CatalogKind.SERIES, tmdbId: 1399 },
      },
    }

    const res = await cinemaClient(alice.headers).getTitle(request)

    expect(
      res.seasons.map((s) => [
        s.seasonNumber,
        s.name,
        s.episodeCount,
        s.airDate,
      ]),
    ).toEqual([
      [0, 'Specials', 3, '2010-01-01'],
      [1, 'Season 1', 10, ''],
      [2, 'Season 2', 10, ''],
    ])

    ctx.tmdb = fakeTmdb()
    tmdbDown = true
    const down = await cinemaClient(alice.headers).getTitle(request)
    expect(down.seasons).toEqual([])
    if (down.title.case !== 'series') {
      throw new Error('expected a series')
    }
    expect(down.title.value.seasons.map((s) => s.seasonNumber)).toEqual([1])
  })

  it('gives a series with no playable episode the state of its first episode', async () => {
    const series = await insertSeries({ tmdbId: 1400 })
    await insertEpisode(series.id, { seasonNumber: 1, episodeNumber: 1 })
    await insertEpisode(series.id, { seasonNumber: 1, episodeNumber: 2 })
    const request = {
      title: {
        case: 'tmdb' as const,
        value: { kind: CatalogKind.SERIES, tmdbId: 1400 },
      },
    }
    const client = cinemaClient(alice.headers)

    // A request on a later episode does not make the series Requested.
    await requestTitle(alice, {
      tmdbSeriesId: 1400,
      seasonNumber: 1,
      episodeNumber: 2,
    })
    expect((await client.getTitle(request)).state).toBe(TitleState.EVICTED)

    await requestTitle(alice, {
      tmdbSeriesId: 1400,
      seasonNumber: 1,
      episodeNumber: 1,
    })
    expect((await client.getTitle(request)).state).toBe(TitleState.REQUESTED)
  })

  it('keeps a movie and a series with the same TMDB ID apart', async () => {
    const movie = await insertMovie({ tmdbId: 42 })
    await attachFile({ movieId: movie.id })
    const series = await insertSeries({ tmdbId: 42 })
    await insertEpisode(series.id)
    const client = cinemaClient(alice.headers)

    const asMovie = await client.getTitle({
      title: { case: 'tmdb', value: { kind: CatalogKind.MOVIE, tmdbId: 42 } },
    })
    const asSeries = await client.getTitle({
      title: { case: 'tmdb', value: { kind: CatalogKind.SERIES, tmdbId: 42 } },
    })

    expect(asMovie.title).toMatchObject({
      case: 'movie',
      value: { id: movie.id },
    })
    expect(asMovie.state).toBe(TitleState.PLAYABLE)
    expect(asSeries.title).toMatchObject({
      case: 'series',
      value: { id: series.id },
    })
    expect(asSeries.state).toBe(TitleState.EVICTED)
  })

  it('answers NotFound for an ID TMDB does not know and an unknown library ID', async () => {
    const client = cinemaClient(alice.headers)
    const requests: GetTitleRequestInit[] = [
      {
        title: { case: 'tmdb', value: { kind: CatalogKind.MOVIE, tmdbId: 9 } },
      },
      {
        title: {
          case: 'library',
          value: {
            target: {
              case: 'seriesId',
              value: '00000000-0000-4000-8000-000000000000',
            },
          },
        },
      },
    ]
    for (const request of requests) {
      expect(await codeOf(client.getTitle(request))).toBe(Code.NotFound)
    }
  })

  it('refuses a request that names no title, an unknown kind or a bad ID', async () => {
    const client = cinemaClient(alice.headers)
    const requests: GetTitleRequestInit[] = [
      {},
      {
        title: {
          case: 'tmdb',
          value: { kind: CatalogKind.UNSPECIFIED, tmdbId: 603 },
        },
      },
      {
        title: { case: 'tmdb', value: { kind: CatalogKind.MOVIE, tmdbId: 0 } },
      },
      {
        title: {
          case: 'library',
          value: { target: { case: 'movieId', value: 'not-a-uuid' } },
        },
      },
      { title: { case: 'library', value: {} } },
    ]
    for (const request of requests) {
      expect(await codeOf(client.getTitle(request))).toBe(Code.InvalidArgument)
    }
  })

  it('serves a title outside the library from a stored similar title and TMDB', async () => {
    // Library movie 603 stores similar movie 604, which is not in the library.
    const library = await insertMovie({ tmdbId: 603 })
    await attachFile({ movieId: library.id })
    await updateMovieDetails(ctx.db, library.id, titleDetails(), NOW)
    tmdbTitles.set(
      'movie:604',
      titleDetails({
        tmdbId: 604,
        title: 'Reloaded on TMDB',
        overview: 'TMDB overview.',
        releaseYear: 2004,
        posterPath: '/tmdb-poster.jpg',
        genres: [
          { tmdbId: 878, name: 'Science Fiction' },
          { tmdbId: 12, name: 'Adventure' },
        ],
        cast: [
          {
            tmdbId: 530,
            name: 'Carrie-Anne Moss',
            profilePath: '/carrie.jpg',
            character: 'Trinity',
          },
          { tmdbId: 531, name: 'No Photo', profilePath: null, character: '' },
        ],
        similar: [
          {
            tmdbId: 603,
            kind: 'movie',
            title: 'The Matrix',
            overview: '',
            releaseYear: 1999,
            posterPath: '/matrix.jpg',
            backdropPath: null,
          },
          {
            tmdbId: 777,
            kind: 'movie',
            title: 'Elsewhere',
            overview: '',
            releaseYear: null,
            posterPath: null,
            backdropPath: null,
          },
        ],
      }),
    )
    await provide({ kind: 'movie', tmdbId: 777 })
    const [sciFi] = await ctx.db
      .select()
      .from(cinemaGenres)
      .where(eq(cinemaGenres.tmdbId, 878))

    const res = await cinemaClient(alice.headers).getTitle({
      title: { case: 'tmdb', value: { kind: CatalogKind.MOVIE, tmdbId: 604 } },
    })

    expect(res.kind).toBe(CatalogKind.MOVIE)
    expect(res.tmdbId).toBe(604)
    expect(res.state).toBe(TitleState.NOT_IN_LIBRARY)
    if (res.title.case !== 'outsideTitle') {
      throw new Error(`expected an outside title, got ${res.title.case}`)
    }
    // Basics come from the stored similar title, the rest from TMDB.
    expect(res.title.value).toMatchObject({
      title: 'The Matrix Reloaded',
      overview: 'Neo returns.',
      releaseYear: 2003,
      backdropUrl: '',
      ageRating: 'R',
    })
    expectProxyUrl(res.title.value.posterUrl, 'poster', 'r.jpg')
    expect(res.title.value.score).toBeCloseTo(8.2)
    expect(res.genres.map((g) => [g.id, g.name])).toEqual([
      ['', 'Adventure'],
      [sciFi!.id, 'Science Fiction'],
    ])
    expect(
      res.cast.map((c) => [c.person!.id, c.person!.name, c.character]),
    ).toEqual([
      ['', 'Carrie-Anne Moss', 'Trinity'],
      ['', 'No Photo', ''],
    ])
    expectProxyUrl(res.cast[0]!.person!.photoUrl, 'photo', 'carrie.jpg')
    expect(res.cast[1]!.person!.photoUrl).toBe('')
    expect(res.crew.map((c) => [c.person!.id, c.person!.name, c.role])).toEqual(
      [['', 'Lana Wachowski', CrewRole.DIRECTOR]],
    )
    expectProxyUrl(res.crew[0]!.person!.photoUrl, 'photo', 'l.jpg')
    expect(res.trailers.map((t) => t.youtubeKey)).toEqual([
      'vKQi3bBA1y8',
      'm8e-FF8MsqU',
    ])
    expect(
      res.similarTitles.map((s) => [s.tmdbId, s.inLibrary, s.libraryId]),
    ).toEqual([
      [603, true, library.id],
      [777, false, ''],
    ])
    expectProxyUrl(res.similarTitles[0]!.posterUrl, 'poster', 'matrix.jpg')
    expect(serialize(res)).not.toContain('tmdb.org')
  })

  it('reads the basics from TMDB when no similar title stores them', async () => {
    tmdbTitles.set(
      'series:1399',
      titleDetails({
        tmdbId: 1399,
        title: 'Some Series',
        overview: 'From TMDB.',
        releaseYear: 2011,
        posterPath: '/s.jpg',
        backdropPath: null,
        seasons: [
          { seasonNumber: 1, name: 'Season 1', episodeCount: 8, airDate: null },
        ],
      }),
    )

    const res = await cinemaClient(alice.headers).getTitle({
      title: {
        case: 'tmdb',
        value: { kind: CatalogKind.SERIES, tmdbId: 1399 },
      },
    })

    expect(res.state).toBe(TitleState.NOT_IN_LIBRARY)
    expect(res.title).toMatchObject({
      case: 'outsideTitle',
      value: {
        title: 'Some Series',
        overview: 'From TMDB.',
        releaseYear: 2011,
      },
    })
    expect(res.crew.map((c) => c.role)).toEqual([CrewRole.CREATOR])
    expect(res.seasons.map((s) => [s.seasonNumber, s.episodeCount])).toEqual([
      [1, 8],
    ])
  })

  it("returns stored basics as Couldn't check when TMDB is down, and Unavailable with none", async () => {
    const library = await insertMovie({ tmdbId: 603 })
    await attachFile({ movieId: library.id })
    await updateMovieDetails(ctx.db, library.id, titleDetails(), NOW)
    tmdbDown = true
    const client = cinemaClient(alice.headers)

    const res = await client.getTitle({
      title: { case: 'tmdb', value: { kind: CatalogKind.MOVIE, tmdbId: 604 } },
    })

    expect(res.state).toBe(TitleState.COULDNT_CHECK)
    expect(res.title).toMatchObject({
      case: 'outsideTitle',
      value: { title: 'The Matrix Reloaded', ageRating: '' },
    })
    expect(res.title.value).not.toHaveProperty('score', expect.anything())
    expect([
      res.genres,
      res.cast,
      res.crew,
      res.trailers,
      res.similarTitles,
    ]).toEqual([[], [], [], [], []])
    expect(
      await codeOf(
        client.getTitle({
          title: {
            case: 'tmdb',
            value: { kind: CatalogKind.MOVIE, tmdbId: 9 },
          },
        }),
      ),
    ).toBe(Code.Unavailable)
  })
})
