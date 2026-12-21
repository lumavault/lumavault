import type {
  DownloaderStatusValue,
  LiveJobReport,
  LiveJobStats,
} from '#/routers/cinema-sources/convert.js'

import {
  DOWNLOADER_STATUS_FRESH_MS,
  LIVE_JOB_EXPIRY_MS,
  SPEED_HISTORY_BUCKET_MS,
  SPEED_HISTORY_POINTS,
} from './constants.js'

/** The lease a job's stats arrived under. */
export interface LiveJobLease {
  leaseToken: string
  leaseExpiresAt: Date
}

/** One running job's latest live stats, keyed by its ID. */
export type LiveJob = { jobId: string } & LiveJobStats

/**
 * The latest job stats and downloader status, held in memory only. Entries expire on their own,
 * so no code path that ends a job needs to clear them.
 */
export interface LiveStatsStore {
  /**
   * Keeps a progress report's stats and conversion progress. Only stats add to the speed history.
   * A new lease token starts the job's history over.
   */
  recordJob(jobId: string, lease: LiveJobLease, report: LiveJobReport): void
  /** Forgets a job's live report once a progress report under its lease carries none. */
  clearJob(jobId: string, leaseToken: string): void
  /** Keeps the downloader status from a claim poll or progress report. */
  recordDownloader(status: DownloaderStatusValue): void
  /** Every job whose stats have not expired. */
  jobs(): LiveJob[]
  /** The downloader status, or null when it has not reported recently. */
  downloader(): DownloaderStatusValue | null
  /** Changes whenever what jobs() or downloader() return changes. */
  version(): number
}

interface JobEntry {
  leaseToken: string
  leaseExpiresAt: number
  reportedAt: number
  report: LiveJobReport
  // Closed bucket averages in a fixed ring; next is where the next one goes.
  ring: number[]
  size: number
  next: number
  // The open bucket, which joins the ring once a report lands in a later one.
  bucketStart: number
  bucketSum: number
  bucketCount: number
}

function bucketOf(at: number): number {
  return Math.floor(at / SPEED_HISTORY_BUCKET_MS) * SPEED_HISTORY_BUCKET_MS
}

function newEntry(
  lease: LiveJobLease,
  report: LiveJobReport,
  at: number,
): JobEntry {
  return {
    leaseToken: lease.leaseToken,
    leaseExpiresAt: lease.leaseExpiresAt.getTime(),
    reportedAt: at,
    report,
    ring: new Array<number>(SPEED_HISTORY_POINTS).fill(0),
    size: 0,
    next: 0,
    bucketStart: bucketOf(at),
    bucketSum: report.stats?.bytesPerSecond ?? 0,
    bucketCount: report.stats ? 1 : 0,
  }
}

function pushPoint(entry: JobEntry, value: number): void {
  entry.ring[entry.next] = value
  entry.next = (entry.next + 1) % SPEED_HISTORY_POINTS
  entry.size = Math.min(entry.size + 1, SPEED_HISTORY_POINTS)
}

// Closes the open bucket and any empty buckets after it, which count as zero speed. With
// today's expiry a silent bucket expires the entry first, so this only keeps points evenly
// spaced if the timings change.
function advanceBucket(entry: JobEntry, bucket: number): void {
  pushPoint(
    entry,
    entry.bucketCount === 0
      ? 0
      : Math.round(entry.bucketSum / entry.bucketCount),
  )
  const skipped = Math.min(
    (bucket - entry.bucketStart) / SPEED_HISTORY_BUCKET_MS - 1,
    SPEED_HISTORY_POINTS,
  )
  for (let i = 0; i < skipped; i++) {
    pushPoint(entry, 0)
  }
  entry.bucketStart = bucket
  entry.bucketSum = 0
  entry.bucketCount = 0
}

function historyOf(entry: JobEntry): LiveJobStats['speedHistory'] {
  const start =
    (entry.next - entry.size + SPEED_HISTORY_POINTS) % SPEED_HISTORY_POINTS
  const points: number[] = []
  for (let i = 0; i < entry.size; i++) {
    points.push(entry.ring[(start + i) % SPEED_HISTORY_POINTS]!)
  }
  return {
    bytesPerSecond: points,
    newestAt: entry.size > 0 ? new Date(entry.bucketStart) : null,
  }
}

export function createLiveStatsStore(
  now: () => number = Date.now,
): LiveStatsStore {
  const entries = new Map<string, JobEntry>()
  let downloader: { status: DownloaderStatusValue; at: number } | null = null
  let version = 0

  function prune(): void {
    const at = now()
    for (const [jobId, entry] of entries) {
      if (
        at - entry.reportedAt > LIVE_JOB_EXPIRY_MS ||
        at >= entry.leaseExpiresAt
      ) {
        entries.delete(jobId)
        version++
      }
    }
    if (downloader && at - downloader.at > DOWNLOADER_STATUS_FRESH_MS) {
      downloader = null
      version++
    }
  }

  return {
    recordJob(jobId, lease, report) {
      // Pruned here too, so finished jobs leave memory with no stream open, and a job back
      // after expiring starts a fresh history.
      prune()
      const at = now()
      const entry = entries.get(jobId)
      if (!entry || entry.leaseToken !== lease.leaseToken) {
        entries.set(jobId, newEntry(lease, report, at))
      } else {
        if (report.stats) {
          const bucket = bucketOf(at)
          if (bucket > entry.bucketStart) {
            advanceBucket(entry, bucket)
          }
          entry.bucketSum += report.stats.bytesPerSecond
          entry.bucketCount++
        }
        entry.leaseExpiresAt = lease.leaseExpiresAt.getTime()
        entry.reportedAt = at
        entry.report = report
      }
      version++
    },
    clearJob(jobId, leaseToken) {
      if (entries.get(jobId)?.leaseToken === leaseToken) {
        entries.delete(jobId)
        version++
      }
    },
    recordDownloader(status) {
      downloader = { status, at: now() }
      version++
    },
    jobs() {
      prune()
      return [...entries].map(([jobId, entry]) => ({
        jobId,
        ...entry.report,
        speedHistory: historyOf(entry),
      }))
    },
    downloader() {
      prune()
      return downloader?.status ?? null
    },
    version() {
      prune()
      return version
    },
  }
}

/** The API process's one store, fed by the downloader RPCs and read by the live stat streams. */
export const liveDownloadStats = createLiveStatsStore()
