// What a running job's progress bar shows: its conversion step, copies, saving, or download.
import {
  DownloadStep,
  type DownloadJob,
  type LiveDownloadJob,
  type SavingProgress,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { formatSpeed, formatTimeLeft } from '@lumavault/ui/lib/format-speed'
import {
  CONVERSION_STEPS,
  COPY_STEPS,
  FETCH_DONE_STEPS,
} from '#/components/admin/cinema/sources/constants'
import {
  SAVING_PHASE_LABELS,
  STEP_LABELS,
} from '#/components/admin/cinema/sources/download-job-labels'

export interface RunningJobProgress {
  /** One-decimal percent, or null while the step reports no progress. */
  percent: number | null
  /** What the bar counts, such as "Uploading 3 GB of 9 GB". */
  label: string
  /** Speed and time left, when known. */
  detail: string | null
}

function percentOf(done: bigint, total: bigint): number | null {
  if (total === 0n) return null
  const capped = done > total ? total : done
  // Bigint math keeps precision on files above 2^53 bytes.
  return Number((capped * 1000n) / total) / 10
}

/** Percent downloaded, or null when the total size is not yet known. */
export function jobProgressPercent(job: DownloadJob): number | null {
  return job.totalBytes === undefined
    ? null
    : percentOf(job.downloadedBytes, job.totalBytes)
}

function speedDetail(bytesPerSecond: bigint, secondsLeft: number | undefined) {
  const speed = formatSpeed(bytesPerSecond)
  return secondsLeft === undefined
    ? speed
    : `${speed} · ${formatTimeLeft(secondsLeft)}`
}

/** How far a pass over files being saved is, a job's or one file's. */
export function savingProgress(saving: SavingProgress): RunningJobProgress {
  return {
    percent: percentOf(saving.doneBytes, saving.totalBytes),
    label: `${SAVING_PHASE_LABELS[saving.phase]} ${formatBytes(saving.doneBytes)} of ${formatBytes(saving.totalBytes)}`,
    detail: speedDetail(saving.bytesPerSecond, saving.secondsLeft),
  }
}

/**
 * A running job's progress: the conversion step's, the copies' or the saving pass's while the
 * downloader reports one, nothing for the other steps after the fetch, and the download's before that.
 */
export function runningJobProgress(
  job: DownloadJob,
  live: LiveDownloadJob | undefined,
): RunningJobProgress {
  const conversion = live?.conversion
  if (conversion) {
    return {
      percent: conversion.percent,
      // Live progress can arrive a few seconds before the job's step is read again.
      label: CONVERSION_STEPS.has(job.step)
        ? STEP_LABELS[job.step]
        : STEP_LABELS[DownloadStep.CONVERTING],
      detail:
        conversion.secondsLeft === undefined
          ? null
          : formatTimeLeft(conversion.secondsLeft),
    }
  }
  const copy = live?.copy
  if (copy) {
    return {
      percent: copy.percent,
      label: COPY_STEPS.has(job.step)
        ? STEP_LABELS[job.step]
        : STEP_LABELS[DownloadStep.COPYING],
      detail:
        copy.secondsLeft === undefined
          ? null
          : formatTimeLeft(copy.secondsLeft),
    }
  }
  const saving = live?.saving
  if (saving) {
    return savingProgress(saving)
  }
  if (FETCH_DONE_STEPS.has(job.step)) {
    return { percent: null, label: STEP_LABELS[job.step], detail: null }
  }
  const stats = live?.stats
  const detail = stats
    ? speedDetail(stats.bytesPerSecond, stats.secondsLeft)
    : null
  const percent = jobProgressPercent(job)
  if (percent !== null) {
    return {
      percent,
      label: `${formatBytes(job.downloadedBytes)} of ${formatBytes(job.totalBytes!)}`,
      detail,
    }
  }
  return {
    percent: null,
    label:
      job.downloadedBytes > 0n
        ? `${formatBytes(job.downloadedBytes)} downloaded`
        : 'Waiting for transfer size',
    detail,
  }
}
