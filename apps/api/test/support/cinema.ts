import { randomUUID } from 'node:crypto'
import { HOUSEHOLD_OWNER_ROLE } from '#/auth/constants.js'
import { createMember } from '#/data/auth/member/create-member.js'
import { createOrganization } from '#/data/auth/organization/create-organization.js'
import { getMyListTitleByLibraryId } from '#/data/cinema/my-list/get-my-list.js'
import type { MyListTitle } from '#/data/cinema/my-list/types.js'
import { createHousehold } from '#/data/iam/household/create-household.js'
import type { DbOrTx } from '#/db/index.js'
import {
  cinemaEpisodes,
  cinemaMediaFiles,
  cinemaMovies,
  cinemaSeries,
  cinemaWatchProgress,
} from '#/db/schemas/cinema.js'
import { iamObjectClaims } from '#/db/schemas/iam.js'
import type { IamApp } from '#/iam/constants.js'
import type { ModuleContext } from '#/server/modules.js'

import { signUp, type TestUser } from './context.js'

/** The My List kind and TMDB ID of a library movie or series, for seeding saves. */
export async function myListTitleOf(
  db: DbOrTx,
  title: { movieId: string } | { seriesId: string },
): Promise<MyListTitle> {
  const found =
    'movieId' in title
      ? await getMyListTitleByLibraryId(db, 'movie', title.movieId)
      : await getMyListTitleByLibraryId(db, 'series', title.seriesId)
  if (!found) throw new Error('no such library title')
  return found
}

/** Cinema seed helpers bound to a test context that is created later, in beforeAll. */
export function cinemaSeed(getCtx: () => ModuleContext) {
  let nextTmdbId = 5000

  function uniqueTmdbId(): number {
    nextTmdbId += 1
    return nextTmdbId
  }

  async function makeUserInHousehold(
    email: string,
    householdName: string,
    enabledApps: IamApp[],
  ): Promise<TestUser> {
    const ctx = getCtx()
    const account = await signUp(ctx, email)
    const org = await createOrganization(ctx.db, {
      name: householdName,
      createdAt: new Date(),
    })
    await createMember(ctx.db, {
      organizationId: org.id,
      userId: account.id,
      role: HOUSEHOLD_OWNER_ROLE,
      createdAt: new Date(),
    })
    await createHousehold(ctx.db, {
      householdId: org.id,
      storageCapBytes: 10n * 2n ** 30n,
      enabledApps,
      memberLimit: 5,
    })
    return account
  }

  async function claimObject(
    options: { releasedAt?: Date } = {},
  ): Promise<string> {
    const objectId = `obj-${randomUUID()}`
    await getCtx()
      .db.insert(iamObjectClaims)
      .values({
        objectId,
        app: 'cinema',
        bytes: 1024n,
        releasedAt: options.releasedAt ?? null,
      })
    return objectId
  }

  async function insertMovie(
    overrides: Partial<typeof cinemaMovies.$inferInsert> = {},
  ) {
    const [row] = await getCtx()
      .db.insert(cinemaMovies)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Arrival',
        overview: 'A linguist works with the military.',
        releaseYear: 2016,
        runtimeMinutes: 116,
        ...overrides,
      })
      .returning()
    return row!
  }

  async function insertSeries(
    overrides: Partial<typeof cinemaSeries.$inferInsert> = {},
  ) {
    const [row] = await getCtx()
      .db.insert(cinemaSeries)
      .values({
        tmdbId: uniqueTmdbId(),
        title: 'Andor',
        overview: 'Rebel spy origin.',
        firstAirYear: 2022,
        ...overrides,
      })
      .returning()
    return row!
  }

  async function insertEpisode(
    seriesId: string,
    overrides: Partial<typeof cinemaEpisodes.$inferInsert> = {},
  ) {
    const [row] = await getCtx()
      .db.insert(cinemaEpisodes)
      .values({
        seriesId,
        tmdbId: uniqueTmdbId(),
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Kassa',
        overview: 'Cassian searches for his sister.',
        runtimeMinutes: 42,
        airDate: '2022-09-21',
        ...overrides,
      })
      .returning()
    return row!
  }

  async function attachFile(options: {
    movieId?: string
    episodeId?: string
    addedAt?: Date
    filename?: string
  }) {
    const objectId = await claimObject()
    const [row] = await getCtx()
      .db.insert(cinemaMediaFiles)
      .values({
        objectId,
        filename: options.filename ?? 'video.mp4',
        movieId: options.movieId ?? null,
        episodeId: options.episodeId ?? null,
        container: 'mp4',
        addedAt: options.addedAt ?? new Date(),
      })
      .returning()
    return row!
  }

  async function setProgress(
    values: typeof cinemaWatchProgress.$inferInsert,
  ): Promise<void> {
    await getCtx().db.insert(cinemaWatchProgress).values(values)
  }

  return {
    makeUserInHousehold,
    claimObject,
    insertMovie,
    insertSeries,
    insertEpisode,
    attachFile,
    setProgress,
  }
}
