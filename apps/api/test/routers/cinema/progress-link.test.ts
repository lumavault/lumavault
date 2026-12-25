import { randomUUID } from 'node:crypto'
import { getWatchProgress } from '#/data/cinema/watch-progress/get-watch-progress.js'
import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import { user } from '#/db/schemas/auth.js'
import {
  cinemaEpisodes,
  cinemaMovies,
  cinemaSeries,
} from '#/db/schemas/cinema.js'
import {
  HLS_EXPIRES_PARAM,
  HLS_PLAYER_PARAM,
  HLS_SIGNATURE_CONTEXT,
  HLS_SIGNATURE_PARAM,
  PROGRESS_LINK_MAX_BODY_BYTES,
  PROGRESS_LINK_SIGNATURE_CONTEXT,
  PROGRESS_LINK_VIEWER_PARAM,
} from '#/routers/cinema/constants.js'
import { linkSignature } from '#/routers/cinema/hls.js'
import { createProgressUrlSigner } from '#/routers/cinema/progress-link.js'
import { CINEMA_HLS_PATH, CINEMA_PROGRESS_PATH } from '#/routes.js'
import { createApp } from '#/server/app.js'
import { loadModules, type ModuleContext } from '#/server/modules.js'
import {
  createTestContext,
  signUp,
  TEST_APP_ORIGINS,
  type TestUser,
} from '#test/support/context.js'
import { createTestDatabase, type TestDatabase } from '#test/support/db.js'
import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const CINEMA_WEB_ORIGIN = TEST_APP_ORIGINS[2]!

let database: TestDatabase
let ctx: ModuleContext
let app: Hono
let alice: TestUser
let bob: TestUser
let nextTmdbId = 71_700

function inAnHour(): Date {
  return new Date(Date.now() + 60 * 60 * 1000)
}

async function insertMovie(): Promise<WatchProgressTarget> {
  nextTmdbId += 1
  const [row] = await database.db
    .insert(cinemaMovies)
    .values({ tmdbId: nextTmdbId, title: 'Arrival', releaseYear: 2016 })
    .returning()
  return { kind: 'movie', id: row!.id }
}

async function insertEpisode(): Promise<WatchProgressTarget> {
  nextTmdbId += 2
  const [series] = await database.db
    .insert(cinemaSeries)
    .values({ tmdbId: nextTmdbId, title: 'Andor', firstAirYear: 2022 })
    .returning()
  const [row] = await database.db
    .insert(cinemaEpisodes)
    .values({
      seriesId: series!.id,
      tmdbId: nextTmdbId + 1,
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Kassa',
    })
    .returning()
  return { kind: 'episode', id: row!.id }
}

// A link for the viewer and title, good for an hour unless told otherwise.
function linkFor(
  viewer: TestUser,
  target: WatchProgressTarget,
  expiresAt = inAnHour(),
): URL {
  return new URL(createProgressUrlSigner(ctx)(viewer.id, target, expiresAt))
}

function post(
  link: URL,
  body: unknown = { positionMs: 60_000, durationMs: 600_000 },
  headers: Record<string, string> = {},
) {
  return app.request(`${link.pathname}${link.search}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

beforeAll(async () => {
  database = await createTestDatabase()
  ctx = createTestContext(database)
  app = createApp(ctx, await loadModules())
  alice = await signUp(ctx, 'alice@example.com')
  bob = await signUp(ctx, 'bob@example.com')
}, 120_000)

afterAll(async () => {
  await database?.drop()
})

describe('a good link', () => {
  it('saves the position and length for its viewer and title, with no login', async () => {
    for (const target of [await insertMovie(), await insertEpisode()]) {
      const link = linkFor(alice, target)
      expect(link.origin).toBe(ctx.config.apiUrl)
      expect(link.pathname).toBe(
        `${CINEMA_PROGRESS_PATH}/${target.kind}/${target.id}`,
      )

      const res = await post(link, { positionMs: 61_500, durationMs: 600_000 })

      expect(res.status).toBe(204)
      expect(
        await getWatchProgress(database.db, alice.id, target),
      ).toMatchObject({
        positionMs: 61_500n,
        durationMs: 600_000n,
        finished: false,
      })
      expect(await getWatchProgress(database.db, bob.id, target)).toBeNull()
    }
  })

  it('marks the title finished from 95 percent, and counts the view once', async () => {
    const target = await insertMovie()
    const link = linkFor(alice, target)

    await post(link, { positionMs: 94_999, durationMs: 100_000 })
    expect(await getWatchProgress(database.db, alice.id, target)).toMatchObject(
      { finished: false, watchCount: 0 },
    )

    await post(link, { positionMs: 95_000, durationMs: 100_000 })
    await post(link, { positionMs: 100_000, durationMs: 100_000 })
    expect(await getWatchProgress(database.db, alice.id, target)).toMatchObject(
      { positionMs: 100_000n, finished: true, watchCount: 1 },
    )
  })

  it('saves what it is sent, a repeat and a position of zero included', async () => {
    const target = await insertMovie()
    const link = linkFor(alice, target)

    expect((await post(link)).status).toBe(204)
    expect((await post(link)).status).toBe(204)
    expect(await getWatchProgress(database.db, alice.id, target)).toMatchObject(
      { positionMs: 60_000n },
    )

    expect(
      (await post(link, { positionMs: 0, durationMs: 600_000 })).status,
    ).toBe(204)
    expect(await getWatchProgress(database.db, alice.id, target)).toMatchObject(
      { positionMs: 0n, durationMs: 600_000n },
    )
  })

  it('drops keys it does not know, so a body can grow later', async () => {
    const target = await insertMovie()

    const res = await post(linkFor(alice, target), {
      positionMs: 5000,
      durationMs: 600_000,
      streamId: 'later',
      finished: true,
    })

    expect(res.status).toBe(204)
    expect(await getWatchProgress(database.db, alice.id, target)).toMatchObject(
      { positionMs: 5000n, finished: false },
    )
  })

  it('reads a body posted as plain text', async () => {
    const target = await insertMovie()

    const res = await post(linkFor(alice, target), undefined, {
      'content-type': 'text/plain',
    })

    expect(res.status).toBe(204)
    expect(await getWatchProgress(database.db, alice.id, target)).not.toBeNull()
  })

  it('answers 404 once the title or the viewer is gone', async () => {
    const goneTitle = linkFor(alice, { kind: 'movie', id: randomUUID() })
    expect((await post(goneTitle)).status).toBe(404)

    const gone = await signUp(ctx, 'gone@example.com')
    const link = linkFor(gone, await insertMovie())
    await database.db.delete(user).where(eq(user.id, gone.id))
    expect((await post(link)).status).toBe(404)
  })
})

describe('a link that is wrong, changed or expired', () => {
  it('refuses a link whose signature, viewer, expiry or title was changed', async () => {
    const target = await insertMovie()
    const other = await insertMovie()
    const good = linkFor(alice, target)
    const changed = (edit: (link: URL) => void) => {
      const link = new URL(good)
      edit(link)
      return link
    }

    const links = [
      changed((l) => l.searchParams.set(HLS_SIGNATURE_PARAM, 'A'.repeat(43))),
      changed((l) => l.searchParams.set(PROGRESS_LINK_VIEWER_PARAM, bob.id)),
      changed((l) =>
        l.searchParams.set(
          HLS_EXPIRES_PARAM,
          String(Number(l.searchParams.get(HLS_EXPIRES_PARAM)) + 3600),
        ),
      ),
      changed((l) => {
        l.pathname = `${CINEMA_PROGRESS_PATH}/movie/${other.id}`
      }),
      changed((l) => {
        l.pathname = `${CINEMA_PROGRESS_PATH}/episode/${target.id}`
      }),
    ]
    for (const link of links) {
      expect((await post(link)).status, link.href).toBe(403)
    }

    for (const title of [target, other]) {
      expect(await getWatchProgress(database.db, alice.id, title)).toBeNull()
      expect(await getWatchProgress(database.db, bob.id, title)).toBeNull()
    }
  })

  it('refuses a link that leaves out the signature, expiry or viewer', async () => {
    const target = await insertMovie()

    for (const param of [
      HLS_SIGNATURE_PARAM,
      HLS_EXPIRES_PARAM,
      PROGRESS_LINK_VIEWER_PARAM,
    ]) {
      const link = linkFor(alice, target)
      link.searchParams.delete(param)
      expect((await post(link)).status, param).toBe(401)
    }
    expect(await getWatchProgress(database.db, alice.id, target)).toBeNull()
  })

  it('refuses an expired link', async () => {
    const target = await insertMovie()

    const res = await post(linkFor(alice, target, new Date(Date.now() - 2000)))

    expect(res.status).toBe(401)
    expect(await getWatchProgress(database.db, alice.id, target)).toBeNull()
  })

  it('answers only POST, and only for a movie or an episode', async () => {
    const link = linkFor(alice, await insertMovie())

    const get = await app.request(`${link.pathname}${link.search}`)
    expect(get.status).toBe(404)

    link.pathname = `${CINEMA_PROGRESS_PATH}/series/${randomUUID()}`
    expect((await post(link)).status).toBe(404)
  })
})

describe('playlist and progress signatures', () => {
  // The same path, expiry and parameter signed under each context, so only the context differs.
  function signed(context: string, relPath: string, param: string) {
    const exp = String(Math.floor(inAnHour().getTime() / 1000))
    return {
      exp,
      sig: linkSignature(context, ctx.config.ticketSecret, relPath, exp, param),
    }
  }

  it('refuses a playlist signature on a progress link', async () => {
    const target = await insertMovie()
    const relPath = `/${target.kind}/${target.id}`
    const postWith = ({ exp, sig }: { exp: string; sig: string }) =>
      app.request(
        `${CINEMA_PROGRESS_PATH}${relPath}?${new URLSearchParams({
          [PROGRESS_LINK_VIEWER_PARAM]: alice.id,
          [HLS_EXPIRES_PARAM]: exp,
          [HLS_SIGNATURE_PARAM]: sig,
        })}`,
        {
          method: 'POST',
          body: JSON.stringify({ positionMs: 1000, durationMs: 2000 }),
        },
      )

    const asPlaylist = signed(HLS_SIGNATURE_CONTEXT, relPath, alice.id)
    expect((await postWith(asPlaylist)).status).toBe(403)
    expect(await getWatchProgress(database.db, alice.id, target)).toBeNull()

    const asProgress = signed(
      PROGRESS_LINK_SIGNATURE_CONTEXT,
      relPath,
      alice.id,
    )
    expect((await postWith(asProgress)).status).toBe(204)
  })

  it('refuses a progress signature on a playlist link', async () => {
    const relPath = `/${randomUUID()}/master.m3u8`
    const player = Buffer.from(
      JSON.stringify({ videoObjectId: 'obj-video' }),
    ).toString('base64url')
    const getWith = ({ exp, sig }: { exp: string; sig: string }) =>
      app.request(
        `${CINEMA_HLS_PATH}${relPath}?${new URLSearchParams({
          [HLS_PLAYER_PARAM]: player,
          [HLS_EXPIRES_PARAM]: exp,
          [HLS_SIGNATURE_PARAM]: sig,
        })}`,
      )

    const asProgress = signed(PROGRESS_LINK_SIGNATURE_CONTEXT, relPath, player)
    expect((await getWith(asProgress)).status).toBe(403)

    // Authentic, so the route goes on to look for the file, which does not exist.
    const asPlaylist = signed(HLS_SIGNATURE_CONTEXT, relPath, player)
    expect((await getWith(asPlaylist)).status).toBe(404)
  })
})

describe('the body', () => {
  it('refuses a body over the limit, with or without a declared length', async () => {
    const target = await insertMovie()
    const link = linkFor(alice, target)
    const large = JSON.stringify({
      positionMs: 1000,
      durationMs: 2000,
      padding: 'x'.repeat(PROGRESS_LINK_MAX_BODY_BYTES),
    })

    expect((await post(link, large)).status).toBe(413)
    expect(
      (
        await post(link, large, {
          'content-length': String(Buffer.byteLength(large)),
        })
      ).status,
    ).toBe(413)
    expect(await getWatchProgress(database.db, alice.id, target)).toBeNull()
  })

  it('refuses a body that is not a position and a length in whole milliseconds', async () => {
    const target = await insertMovie()
    const link = linkFor(alice, target)
    const bodies: unknown[] = [
      '',
      'not json',
      '[]',
      'null',
      {},
      { positionMs: 1000 },
      { positionMs: '1000', durationMs: 2000 },
      { positionMs: 1000.5, durationMs: 2000 },
      { positionMs: -1, durationMs: 2000 },
      { positionMs: 1000, durationMs: 1e300 },
    ]

    for (const body of bodies) {
      const res = await post(link, body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(await res.json()).toEqual({ error: expect.any(String) })
    }
    expect(await getWatchProgress(database.db, alice.id, target)).toBeNull()
  })
})

describe('a post from the receiver page', () => {
  it('passes the preflight a JSON post causes from the Cinema web address', async () => {
    const link = linkFor(alice, await insertMovie())

    const res = await app.request(`${link.pathname}${link.search}`, {
      method: 'OPTIONS',
      headers: {
        origin: CINEMA_WEB_ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    })

    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe(
      CINEMA_WEB_ORIGIN,
    )
    expect(res.headers.get('access-control-allow-methods')).toContain('POST')
    expect(
      res.headers.get('access-control-allow-headers')?.toLowerCase(),
    ).toContain('content-type')
  })

  it('saves a post from the Cinema web address that carries no cookie', async () => {
    const target = await insertMovie()

    const res = await post(linkFor(alice, target), undefined, {
      origin: CINEMA_WEB_ORIGIN,
    })

    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe(
      CINEMA_WEB_ORIGIN,
    )
    expect(await getWatchProgress(database.db, alice.id, target)).not.toBeNull()
  })

  it('refuses a post from any other web address', async () => {
    const target = await insertMovie()

    const res = await post(linkFor(alice, target), undefined, {
      origin: 'https://elsewhere.example',
    })

    expect(res.status).toBe(403)
    expect(await getWatchProgress(database.db, alice.id, target)).toBeNull()
  })
})
