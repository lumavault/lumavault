import { create } from '@bufbuild/protobuf'
import {
  DownloadJobSchema,
  DownloadStep,
  LiveDownloadJobSchema,
  SavingPhase,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { runningJobProgress } from '#/components/admin/cinema/sources/running-job-progress'
import { describe, expect, it } from 'vitest'

function job(step: DownloadStep): DownloadJob {
  return create(DownloadJobSchema, {
    id: 'job-1',
    step,
    downloadedBytes: 419_430_400n,
    totalBytes: 419_430_400n,
  })
}

describe('runningJobProgress', () => {
  it('shows the download before the fetch ends', () => {
    const live = create(LiveDownloadJobSchema, {
      stats: { bytesPerSecond: 2_097_152n, secondsLeft: 90 },
    })
    expect(
      runningJobProgress(
        create(DownloadJobSchema, {
          step: DownloadStep.DOWNLOADING,
          downloadedBytes: 104_857_600n,
          totalBytes: 419_430_400n,
        }),
        live,
      ),
    ).toEqual({
      percent: 25,
      label: '100 MB of 400 MB',
      detail: '2 MB/s · 2 min left',
    })
  })

  it('shows no percent while waiting for a slot or finishing the conversion', () => {
    for (const step of [
      DownloadStep.WAITING_FOR_CONVERSION,
      DownloadStep.CONVERTING,
      DownloadStep.FINISHING_CONVERSION,
      DownloadStep.SAVING,
    ]) {
      expect(runningJobProgress(job(step), undefined).percent).toBeNull()
    }
    expect(
      runningJobProgress(job(DownloadStep.WAITING_FOR_CONVERSION), undefined)
        .label,
    ).toBe('Waiting for a conversion slot')
  })

  it('shows the conversion while it reports', () => {
    const live = create(LiveDownloadJobSchema, {
      conversion: { percent: 42, secondsLeft: 600 },
    })
    expect(runningJobProgress(job(DownloadStep.CONVERTING), live)).toEqual({
      percent: 42,
      label: 'Converting',
      detail: '10 min left',
    })
  })

  it('shows the saving pass with its phase, bytes, and speed', () => {
    const live = create(LiveDownloadJobSchema, {
      saving: {
        phase: SavingPhase.UPLOADING,
        doneBytes: 1_073_741_824n,
        totalBytes: 4_294_967_296n,
        bytesPerSecond: 52_428_800n,
      },
    })
    expect(runningJobProgress(job(DownloadStep.SAVING), live)).toEqual({
      percent: 25,
      label: 'Uploading 1 GB of 4 GB',
      detail: '50 MB/s',
    })
  })
})
