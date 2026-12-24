import {
  CopyKind,
  CopyQueueStep,
  DownloadJobKind,
  DownloadJobStatus,
  DownloadStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { scenarios } from '#/seed/index'
import { signInSuperAdmin } from '#/seed/session'
import { startSeedStack, type SeedStack } from '#test/support/seed-stack'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('cinema-copy-queue seed scenario', () => {
  let stack: SeedStack

  beforeAll(async () => {
    stack = await startSeedStack('copyqueue')
  }, 180_000)

  afterAll(async () => {
    await stack?.close()
  }, 60_000)

  it('reports copy work until stopped, and a second run takes over', async () => {
    const { cinemaSources } = await signInSuperAdmin(stack.ctx)
    for (let run = 0; run < 2; run++) {
      const stop = new AbortController()
      const running = scenarios['cinema-copy-queue']({
        ...stack.ctx,
        signal: stop.signal,
      })
      try {
        for await (const {
          downloader,
          jobs,
        } of cinemaSources.watchDownloadStats(
          {},
          {
            signal: AbortSignal.any([stop.signal, AbortSignal.timeout(60_000)]),
          },
        )) {
          const [film, saving, , upgrade, savingUpgrade] =
            downloader?.copyQueue ?? []
          if (!film?.percent) continue
          expect(film).toMatchObject({
            displayTitle: 'Seed Copies Film (2021)',
            step: CopyQueueStep.ENCODING,
          })
          expect(upgrade).toMatchObject({
            displayTitle: 'Seed Copies Upgrade (2019)',
            step: CopyQueueStep.WAITING,
          })
          expect(jobs.some((j) => j.copy?.kind === CopyKind.H264_1080P)).toBe(
            true,
          )
          expect(saving?.files.map((file) => file.kind)).toEqual([
            CopyKind.H264_1080P,
            CopyKind.H264_720P,
            CopyKind.H264_480P,
          ])
          expect(savingUpgrade?.files.map((file) => file.kind)).toEqual([
            CopyKind.UNSPECIFIED,
            CopyKind.H264_1080P,
            CopyKind.H264_720P,
          ])
          for (const { files } of [saving!, savingUpgrade!]) {
            expect(files.filter((file) => file.progress)).toHaveLength(1)
          }
          break
        }
      } finally {
        stop.abort()
        await running
      }
    }
    const { jobs } = await cinemaSources.listDownloadJobs({
      statuses: [DownloadJobStatus.DOWNLOADING],
    })
    expect(jobs).toHaveLength(2)
    expect(jobs.every((j) => j.kind === DownloadJobKind.UPGRADE)).toBe(true)
    const waiting = jobs.find((j) => j.step === DownloadStep.WAITING_FOR_COPIES)
    expect(jobs.some((j) => j.step === DownloadStep.SAVING)).toBe(true)
    // The second run replaced the first one's history, and its reports added nothing to it.
    const { events } = await cinemaSources.getDownloadJobEvents({
      jobId: waiting!.id,
    })
    expect(events).toHaveLength(8)
  }, 240_000)
})
