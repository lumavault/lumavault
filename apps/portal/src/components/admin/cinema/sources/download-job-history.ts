// Reads a download job's event log into the offer each event means and the job's timings.
import { timestampMs } from '@bufbuild/protobuf/wkt'
import {
  CandidateOutcome,
  DownloadJobStatus,
  DownloadStep,
  RequestMode,
  type DownloadJob,
  type DownloadJobEvent,
  type RankedCandidate,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'

/**
 * Which offer an event's candidate index points at. Rank is the offer's position in the
 * ranked event, counting from 0. Slot is the index the event itself carries, which differs
 * from the rank after a race moved its winner to the front of the untried candidates.
 */
export interface OfferRef {
  rank: number
  slot: number
}

function candidateIndexOf(event: DownloadJobEvent): number | null {
  const d = event.details
  switch (d.case) {
    case 'attemptStarted':
    case 'attemptFailed':
    case 'finished':
      return d.value.candidateIndex
    case 'fileChosen':
      return d.value.choice?.candidateIndex ?? null
    case 'raceFinished':
      return d.value.winnerIndex
    default:
      return null
  }
}

/**
 * Maps each event that names a candidate to the ranked offer it means. Replays the API's
 * reordering: a race moves its winner into the current attempt's slot, and a new ranking
 * starts over. Race events, and a file choice reported for a race winner, use the order
 * from before the move.
 */
export function offerRefs(events: DownloadJobEvent[]): Map<string, OfferRef> {
  const refs = new Map<string, OfferRef>()
  // order[slot] is the rank of the offer now stored at that slot.
  let order: number[] = []
  let beforeRace: number[] | null = null
  let attempts = 0
  const rankAt = (list: number[], slot: number) => list[slot] ?? slot

  for (const event of events) {
    const d = event.details
    if (d.case === 'ranked') {
      order = d.value.candidates
        .filter((c) => c.verdict?.rank !== undefined && isStored(c))
        .map((c) => c.verdict!.rank!)
        .sort((a, b) => a - b)
      beforeRace = null
      attempts = 0
      continue
    }
    const slot = candidateIndexOf(event)
    if (slot === null) continue

    if (d.case === 'raceFinished') {
      refs.set(event.id, { rank: rankAt(order, slot), slot })
      beforeRace = order
      const next = [...order]
      const [winner] = next.splice(slot, 1)
      next.splice(attempts, 0, winner ?? slot)
      order = next
      continue
    }
    // The downloader names a race winner's file by its race index until an attempt fails.
    const list = d.case === 'fileChosen' && beforeRace ? beforeRace : order
    refs.set(event.id, { rank: rankAt(list, slot), slot })
    if (d.case === 'attemptFailed') {
      attempts += 1
      beforeRace = null
    }
  }
  return refs
}

function isStored(c: RankedCandidate): boolean {
  const outcome = c.verdict?.outcome
  return (
    outcome === CandidateOutcome.KEPT ||
    outcome === CandidateOutcome.KEPT_BY_FALLBACK
  )
}

/** A duration, or null when it never started; open when it is still running. */
export interface Span {
  ms: number | null
  open: boolean
}

export interface ViewerTimings {
  userId: string
  name: string
  /** From opening the watch page to the first frame. */
  firstFrameMs: number | null
  /** From the viewer's request to the first frame. */
  timeToPlayMs: number | null
  bufferingMs: number
  bufferingSpells: number
}

export interface JobTimings {
  /** Request until a downloader first claimed the job. */
  queued: Span
  steps: { step: DownloadStep; span: Span }[]
  /** Request until the relay served it, or until the library had it for When ready jobs. */
  toServe: Span
  servesFromLibrary: boolean
  viewers: ViewerTimings[]
}

export const TIMED_STEPS = [
  DownloadStep.WAITING_FOR_DISK,
  DownloadStep.CONNECTING,
  DownloadStep.DOWNLOADING,
  DownloadStep.PREPARING_PLAYBACK,
  DownloadStep.CONVERTING,
  DownloadStep.SAVING,
] as const

// Events after which the downloader is no longer in the step it last reported.
const STEP_ENDERS = new Set<DownloadJobEvent['details']['case']>([
  'claimed',
  'attemptFailed',
  'released',
  'requeued',
  'finished',
  'unavailable',
  'cancelled',
])

export function isActive(job: DownloadJob): boolean {
  return (
    job.status === DownloadJobStatus.QUEUED ||
    job.status === DownloadJobStatus.DOWNLOADING
  )
}

function at(event: DownloadJobEvent): number {
  return event.occurredAt ? timestampMs(event.occurredAt) : 0
}

/** The mode the job's first request asked for, falling back to the ranking's. */
export function jobMode(events: DownloadJobEvent[]): RequestMode {
  for (const e of events) {
    if (e.details.case === 'requested' || e.details.case === 'ranked') {
      return e.details.value.mode
    }
  }
  return RequestMode.UNSPECIFIED
}

/** Works out the job's timings from its log. Spans still running end at now. */
export function jobTimings(
  job: DownloadJob,
  events: DownloadJobEvent[],
  now: number,
): JobTimings {
  const active = isActive(job)
  const requested = events.find((e) => e.details.case === 'requested')
  const start = requested
    ? at(requested)
    : job.createdAt
      ? timestampMs(job.createdAt)
      : null

  const firstClaim = events.find((e) => e.details.case === 'claimed')
  const queued: Span =
    start === null
      ? { ms: null, open: false }
      : firstClaim
        ? { ms: at(firstClaim) - start, open: false }
        : { ms: active ? now - start : null, open: active }

  const totals = new Map<DownloadStep, Span>()
  let current: { step: DownloadStep; since: number } | null = null
  const close = (until: number) => {
    if (!current) return
    const prev = totals.get(current.step)?.ms ?? 0
    totals.set(current.step, {
      ms: prev + (until - current.since),
      open: false,
    })
    current = null
  }
  for (const e of events) {
    if (e.details.case === 'stepChanged') {
      close(at(e))
      current = { step: e.details.value.step, since: at(e) }
    } else if (STEP_ENDERS.has(e.details.case)) {
      close(at(e))
    }
  }
  if (current !== null) {
    const open: { step: DownloadStep; since: number } = current
    close(active ? now : open.since)
    totals.set(open.step, { ...totals.get(open.step)!, open: active })
  }

  const servesFromLibrary = jobMode(events) === RequestMode.WHEN_READY
  const served = events.find(
    (e) =>
      e.details.case === (servesFromLibrary ? 'finished' : 'servingStarted'),
  )
  const toServe: Span =
    start === null
      ? { ms: null, open: false }
      : served
        ? { ms: at(served) - start, open: false }
        : { ms: active ? now - start : null, open: active }

  return {
    queued,
    steps: TIMED_STEPS.map((step) => ({
      step,
      span: totals.get(step) ?? { ms: null, open: false },
    })),
    toServe,
    servesFromLibrary,
    viewers: viewerTimings(events, start),
  }
}

// Viewers who asked for the relay or reported watching it, in the order they first appear.
function viewerTimings(
  events: DownloadJobEvent[],
  jobStart: number | null,
): ViewerTimings[] {
  type Tracked = ViewerTimings & { requestedAt: number; asked: boolean }
  const viewers = new Map<string, Tracked>()
  const viewer = (e: DownloadJobEvent) => {
    let v = viewers.get(e.userId)
    if (!v) {
      v = {
        userId: e.userId,
        name: e.userName || 'Deleted account',
        firstFrameMs: null,
        timeToPlayMs: null,
        bufferingMs: 0,
        bufferingSpells: 0,
        requestedAt: jobStart ?? at(e),
        asked: false,
      }
      viewers.set(e.userId, v)
    }
    return v
  }
  for (const e of events) {
    if (!e.userId) continue
    const d = e.details
    if (d.case === 'requested' || d.case === 'joined') {
      if (d.value.mode === RequestMode.WHEN_READY) continue
      const v = viewer(e)
      if (!v.asked) {
        v.requestedAt = at(e)
        v.asked = true
      }
    } else if (d.case === 'firstFrame') {
      const v = viewer(e)
      if (v.firstFrameMs === null) {
        v.firstFrameMs = d.value.firstFrameMs
        v.timeToPlayMs = at(e) - v.requestedAt
      }
    } else if (d.case === 'buffering') {
      const v = viewer(e)
      v.bufferingMs += d.value.spell?.durationMs ?? 0
      v.bufferingSpells += 1
    }
  }
  return [...viewers.values()].map(
    ({ requestedAt: _at, asked: _asked, ...v }) => v,
  )
}
