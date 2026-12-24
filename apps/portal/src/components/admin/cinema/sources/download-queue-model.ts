// Pure queue ordering, tier classification, and worker slot modeling for the Downloads view.
import { create } from '@bufbuild/protobuf'
import { timestampMs } from '@bufbuild/protobuf/wkt'
import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CopyQueueEntrySchema,
  DownloadJobKind,
  DownloadJobStatus,
  RequestMode,
  RequestPriority,
  type CopyQueueEntry,
  type DownloadJob,
  type DownloadJobEvent,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  COPY_STEPS,
  DEFAULT_WORKER_SLOTS,
} from '#/components/admin/cinema/sources/constants'

export type QueueTierKey =
  'instant' | 'high' | 'medium' | 'low' | 'upgrade' | 'redownload'

export interface QueueTierMeta {
  key: QueueTierKey
  rank: 'S' | 'A' | 'B' | 'C' | 'D' | 'E'
  label: string
  subtitle: string
  description: string
  railClass: string
  badgeClass: string
}

export const QUEUE_TIERS: readonly QueueTierMeta[] = [
  {
    key: 'instant',
    rank: 'S',
    label: 'Instant',
    subtitle: 'Play now',
    description:
      'Claimed first and can preempt Download slots when all slots are busy.',
    railClass:
      'bg-rose-500/15 text-rose-700 border-rose-500/30 dark:bg-rose-500/20 dark:text-rose-300',
    badgeClass:
      'bg-rose-500/15 text-rose-700 border-rose-500/30 dark:bg-rose-500/25 dark:text-rose-200',
  },
  {
    key: 'high',
    rank: 'A',
    label: 'High',
    subtitle: 'Priority requests',
    description: 'Single movies and explicitly requested episodes.',
    railClass:
      'bg-amber-500/15 text-amber-800 border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-300',
    badgeClass:
      'bg-amber-500/15 text-amber-800 border-amber-500/30 dark:bg-amber-500/25 dark:text-amber-200',
  },
  {
    key: 'medium',
    rank: 'B',
    label: 'Medium',
    subtitle: 'Standard queue',
    description: 'Season requests and queued follow-up episodes.',
    railClass:
      'bg-sky-500/15 text-sky-700 border-sky-500/30 dark:bg-sky-500/20 dark:text-sky-300',
    badgeClass:
      'bg-sky-500/15 text-sky-700 border-sky-500/30 dark:bg-sky-500/25 dark:text-sky-200',
  },
  {
    key: 'low',
    rank: 'C',
    label: 'Low',
    subtitle: 'Background requests',
    description: 'Low-priority viewer requests waiting behind higher tiers.',
    railClass:
      'bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:bg-emerald-500/20 dark:text-emerald-300',
    badgeClass:
      'bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:bg-emerald-500/25 dark:text-emerald-200',
  },
  {
    key: 'upgrade',
    rank: 'D',
    label: 'Upgrades',
    subtitle: 'Quality upgrades',
    description:
      'Automatic upgrades that wait behind every viewer-requested title.',
    railClass:
      'bg-violet-500/15 text-violet-700 border-violet-500/30 dark:bg-violet-500/20 dark:text-violet-300',
    badgeClass:
      'bg-violet-500/15 text-violet-700 border-violet-500/30 dark:bg-violet-500/25 dark:text-violet-200',
  },
  {
    key: 'redownload',
    rank: 'E',
    label: 'Re-downloads',
    subtitle: 'Stored titles fetched again',
    description:
      'Stored titles downloaded again at their quality or better, behind upgrades and a few at a time. One that lacks a wanted language can come back lower, down to 1080p.',
    railClass:
      'bg-slate-500/15 text-slate-700 border-slate-500/30 dark:bg-slate-500/20 dark:text-slate-300',
    badgeClass:
      'bg-slate-500/15 text-slate-700 border-slate-500/30 dark:bg-slate-500/25 dark:text-slate-200',
  },
] as const

const TIER_ORDER: Record<QueueTierKey, number> = {
  instant: 0,
  high: 1,
  medium: 2,
  low: 3,
  upgrade: 4,
  redownload: 5,
}

export interface JobEnrichment {
  mode: RequestMode
  stalled: boolean
  serving: boolean
  requesters: string[]
  claimedAtMs: number | null
  loaded: boolean
}

export interface JobArtwork {
  posterUrl: string
  backdropUrl: string
  releaseYear?: number
}

export interface EnrichedJob {
  job: DownloadJob
  enrichment: JobEnrichment
  artwork: JobArtwork | null
}

export interface WorkerSlot {
  index: number
  job: EnrichedJob | null
}

export interface QueuedJobEntry extends EnrichedJob {
  queuePosition: number
  tier: QueueTierMeta
}

export interface QueuedTierGroup {
  tier: QueueTierMeta
  items: QueuedJobEntry[]
}

/** One title's queued jobs in a tier: a movie, or every waiting episode of one series. */
export interface QueuedTitleGroup {
  key: string
  title: string
  items: QueuedJobEntry[]
}

/** A title in the downloader's copy queue, with its job while that is still open. */
export interface CopyQueueRow {
  entry: CopyQueueEntry
  /** Set for an upgrade or re-download, null for a new title. */
  job: EnrichedJob | null
}

export interface CatalogLookup {
  key: string
  query: string
  kind: CatalogKind
  tmdbId: number
}

export const EMPTY_ENRICHMENT: JobEnrichment = {
  mode: RequestMode.UNSPECIFIED,
  stalled: false,
  serving: false,
  requesters: [],
  claimedAtMs: null,
  loaded: false,
}

/** Extracts live mode, stall/serving flags, and requesters from job events. */
export function summarizeJobEvents(
  events: DownloadJobEvent[] | undefined,
): JobEnrichment {
  if (!events) {
    return EMPTY_ENRICHMENT
  }

  let mode = RequestMode.UNSPECIFIED
  let stalled = false
  let serving = false
  let claimedAtMs: number | null = null
  const requesters = new Set<string>()

  for (const event of events) {
    const d = event.details
    switch (d.case) {
      case 'requested':
      case 'joined':
        if (event.userName) {
          requesters.add(event.userName)
        }
        if (d.value.mode === RequestMode.ASAP) {
          mode = d.value.mode
        } else if (mode === RequestMode.UNSPECIFIED) {
          mode = d.value.mode
        }
        break
      case 'ranked':
        if (mode === RequestMode.UNSPECIFIED) {
          mode = d.value.mode
        }
        break
      case 'claimed':
        claimedAtMs = event.occurredAt ? timestampMs(event.occurredAt) : null
        stalled = false
        serving = false
        break
      case 'servingStarted':
        serving = true
        break
      case 'stallStarted':
        stalled = true
        break
      case 'stallEnded':
        stalled = false
        break
      case 'attemptFailed':
      case 'released':
      case 'requeued':
        stalled = false
        serving = false
        break
      default:
        break
    }
  }

  return {
    mode,
    stalled,
    serving,
    requesters: [...requesters],
    claimedAtMs,
    loaded: true,
  }
}

export function isRelayMode(mode: RequestMode): boolean {
  return mode === RequestMode.ASAP
}

/** True for upgrades and re-downloads, the jobs no viewer asked for. */
export function isAutomaticJob(job: DownloadJob): boolean {
  return (
    job.kind === DownloadJobKind.UPGRADE ||
    job.kind === DownloadJobKind.REDOWNLOAD
  )
}

/**
 * Maps a job to its claim-order tier: S (Instant), A (High), B (Medium), C (Low), D (Upgrade),
 * E (Re-download).
 */
export function classifyQueueTier(
  job: DownloadJob,
  enrichment: JobEnrichment,
): QueueTierKey {
  if (job.kind === DownloadJobKind.UPGRADE) {
    return 'upgrade'
  }
  if (job.kind === DownloadJobKind.REDOWNLOAD) {
    return 'redownload'
  }
  if (isRelayMode(enrichment.mode)) {
    return 'instant'
  }
  switch (job.priority) {
    case RequestPriority.HIGH:
      return 'high'
    case RequestPriority.LOW:
      return 'low'
    case RequestPriority.MEDIUM:
    default:
      return 'medium'
  }
}

export function tierMetaFor(key: QueueTierKey): QueueTierMeta {
  return QUEUE_TIERS.find((tier) => tier.key === key) ?? QUEUE_TIERS[2]!
}

function createdMs(job: DownloadJob): number {
  return job.createdAt ? timestampMs(job.createdAt) : 0
}

/**
 * Joins the downloader's copy queue with the open jobs. A job making its copies, or waiting to,
 * always gets a row, also while the downloader's status is unknown. A row's job holds no worker
 * slot, so show it nowhere else.
 */
export function buildCopyQueue(
  entries: CopyQueueEntry[],
  activeJobs: ReadonlyMap<string, EnrichedJob>,
): CopyQueueRow[] {
  const rows: CopyQueueRow[] = []
  const listed = new Set<string>()
  for (const entry of entries) {
    // A new title's job runs again when the downloader was killed just before its finish. It then
    // downloads in a slot of its own, and later has a second entry, which waits behind the first.
    if (!listed.has(entry.jobId)) {
      listed.add(entry.jobId)
      const job = activeJobs.get(entry.jobId)
      rows.push({ entry, job: job && isAutomaticJob(job.job) ? job : null })
    }
  }
  for (const [jobId, job] of activeJobs) {
    if (!listed.has(jobId) && COPY_STEPS.has(job.job.step)) {
      const { displayTitle } = job.job
      rows.push({
        entry: create(CopyQueueEntrySchema, { jobId, displayTitle }),
        job,
      })
    }
  }
  return rows
}

/** Places downloading jobs into stable worker slots and fills remaining capacity with idle slots. */
export function buildWorkerSlots(
  downloading: EnrichedJob[],
  minSlots = DEFAULT_WORKER_SLOTS,
): WorkerSlot[] {
  const ordered = [...downloading].sort((a, b) => {
    const aStart = a.enrichment.claimedAtMs ?? createdMs(a.job)
    const bStart = b.enrichment.claimedAtMs ?? createdMs(b.job)
    if (aStart !== bStart) {
      return aStart - bStart
    }
    return a.job.id.localeCompare(b.job.id)
  })
  const totalSlots = Math.max(minSlots, ordered.length)
  return Array.from({ length: totalSlots }, (_, index) => ({
    index,
    job: ordered[index] ?? null,
  }))
}

/**
 * Groups queued jobs, given in the server's claim order, into the six tiers with 1-based
 * positions. A job never lands in an earlier tier than the job ahead of it, so a job whose
 * events are not loaded cannot jump ahead of the tier the line has already reached.
 */
export function buildQueueTiers(queued: EnrichedJob[]): QueuedTierGroup[] {
  const buckets = new Map<QueueTierKey, QueuedJobEntry[]>(
    QUEUE_TIERS.map((tier) => [tier.key, []]),
  )
  let reached = 0
  queued.forEach((entry, index) => {
    reached = Math.max(
      reached,
      TIER_ORDER[classifyQueueTier(entry.job, entry.enrichment)],
    )
    const tier = QUEUE_TIERS[reached]!
    buckets.get(tier.key)!.push({
      ...entry,
      queuePosition: index + 1,
      tier,
    })
  })
  return QUEUE_TIERS.map((tier) => ({
    tier,
    items: buckets.get(tier.key) ?? [],
  }))
}

/** Groups a tier's jobs by title, keeping each group where its first job sits in claim order. */
export function groupQueuedByTitle(
  items: QueuedJobEntry[],
): QueuedTitleGroup[] {
  const groups = new Map<string, QueuedTitleGroup>()
  for (const entry of items) {
    const target = entry.job.target?.target
    const key =
      target?.case === 'episode'
        ? `series:${target.value.tmdbSeriesId}`
        : `job:${entry.job.id}`
    const group = groups.get(key)
    if (group) {
      group.items.push(entry)
    } else {
      groups.set(key, {
        key,
        title:
          target?.case === 'episode'
            ? (catalogLookupForJob(entry.job)?.query ?? entry.job.displayTitle)
            : entry.job.displayTitle,
        items: [entry],
      })
    }
  }
  return [...groups.values()]
}

/** Builds a deduplicated SearchCatalog lookup key for a movie or episode job. */
export function catalogLookupForJob(job: DownloadJob): CatalogLookup | null {
  const target = job.target?.target
  if (!target) {
    return null
  }
  if (target.case === 'tmdbMovieId') {
    const query = job.displayTitle.replace(/\s*\(\d{4}\)\s*$/, '').trim()
    if (!query) return null
    return {
      key: `movie:${target.value}`,
      query,
      kind: CatalogKind.MOVIE,
      tmdbId: target.value,
    }
  }
  if (target.case === 'episode') {
    const query = job.displayTitle.replace(/\s+S\d+E\d+.*$/i, '').trim()
    if (!query) return null
    return {
      key: `series:${target.value.tmdbSeriesId}`,
      query,
      kind: CatalogKind.SERIES,
      tmdbId: target.value.tmdbSeriesId,
    }
  }
  return null
}

/** Short label for the job's target, such as S01E02 or Movie. */
export function targetBadgeLabel(job: DownloadJob): string | null {
  const target = job.target?.target
  if (!target) return null
  if (target.case === 'episode') {
    const s = String(target.value.seasonNumber).padStart(2, '0')
    const e = String(target.value.episodeNumber).padStart(2, '0')
    return `S${s}E${e}`
  }
  if (target.case === 'tmdbMovieId') {
    return 'Movie'
  }
  return null
}

export function isDownloadingJob(job: DownloadJob): boolean {
  return job.status === DownloadJobStatus.DOWNLOADING
}

export function isQueuedJob(job: DownloadJob): boolean {
  return job.status === DownloadJobStatus.QUEUED
}
