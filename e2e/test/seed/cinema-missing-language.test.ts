import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { DownloadJobStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { SEED_MOVIES, SEED_SHOW } from '#/seed/cinema-missing-language'
import { scenarios } from '#/seed/index'
import { signInSuperAdmin } from '#/seed/session'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('cinema-missing-language seed scenario', () => {
  let stack: SeedStack

  beforeAll(async () => {
    stack = await startSeedStack('missinglanguage')
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('adds a queued and a running episode that a change of language affects and two stored movies, and a second run changes nothing', async () => {
    await scenarios['cinema-missing-language'](stack.ctx)
    await scenarios['cinema-missing-language'](stack.ctx)

    const { cinemaSources } = await signInSuperAdmin(stack.ctx)
    const change = {
      title: { kind: CatalogKind.SERIES, tmdbId: SEED_SHOW.tmdbId },
      audioLanguage: 'hi',
    }
    expect(await cinemaSources.checkTitleAudioChange(change)).toMatchObject({
      waitingDownloads: 1,
      runningDownloads: 1,
    })
    await cinemaSources.setTitleAudio(change)
    expect(await cinemaSources.checkTitleAudioChange(change)).toMatchObject({
      waitingDownloads: 0,
      runningDownloads: 1,
    })
    const { jobs } = await cinemaSources.listDownloadJobs({})
    expect(
      jobs
        .filter((job) => job.status === DownloadJobStatus.QUEUED)
        .map((job) => job.displayTitle),
    ).toEqual(['Frieren S01E03'])
    const { titles } = await cinemaSources.getRequestStatuses({
      targets: Object.values(SEED_MOVIES).map(({ tmdbId }) => ({
        target: { case: 'tmdbMovieId', value: tmdbId },
      })),
    })
    expect(titles.map((title) => title.storedAudioLanguages)).toEqual([
      ['te'],
      ['en'],
    ])
  }, 240_000)
})
