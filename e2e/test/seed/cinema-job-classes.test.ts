import {
  DownloadJobKind,
  DownloadJobStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { scenarios } from '#/seed/index'
import { signInSuperAdmin } from '#/seed/session'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('cinema-job-classes seed scenario', () => {
  let stack: SeedStack

  beforeAll(async () => {
    stack = await startSeedStack('jobclasses')
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('adds a cancelled job of each class, and a second run changes nothing', async () => {
    await scenarios['cinema-job-classes'](stack.ctx)
    await scenarios['cinema-job-classes'](stack.ctx)

    const { cinemaSources } = await signInSuperAdmin(stack.ctx)
    const { jobs } = await cinemaSources.listDownloadJobs({})
    expect(jobs.map((job) => job.status)).toEqual(
      Array(4).fill(DownloadJobStatus.CANCELLED),
    )
    expect(jobs.map((job) => job.kind).sort()).toEqual([
      DownloadJobKind.REQUEST,
      DownloadJobKind.REQUEST,
      DownloadJobKind.UPGRADE,
      DownloadJobKind.REDOWNLOAD,
    ])
  }, 240_000)
})
