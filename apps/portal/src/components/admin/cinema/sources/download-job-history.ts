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

/** One timed row inside an offer: a step the downloader reported, or a wait for storage. */
export interface OfferStepTime {
  step: DownloadStep | 'storageWait'
  span: Span
  /** Time stalled while downloading, set on the Downloading row only. */
  stalledMs?: number
}

export interface OfferTimings {
  ref: OfferRef | undefined
  /** Running, or how the offer ended. */
  outcome: 'running' | 'failed' | 'finished' | 'stopped'
  /** From the offer's start to its end, waits inside it included. */
  span: Span
  steps: OfferStepTime[]
}

export interface JobTimings {
  /** Request until the job ended, or until now while it runs. */
  total: Span
  /** Time nothing was worked on: waiting in line plus every wait inside an offer. */
  idle: Span
  /** Time no offer was running: before the first claim and back in the queue. */
  waitingInLine: Span
  offers: OfferTimings[]
  /** Request until the relay served it, or until the library had it for Download jobs. */
  toServe: Span
  servesFromLibrary: boolean
  viewers: ViewerTimings[]
}

export const TIMED_STEPS = [
  DownloadStep.WAITING_FOR_DISK,
  DownloadStep.CONNECTING,
  DownloadStep.DOWNLOADING,
  DownloadStep.PREPARING_PLAYBACK,
  DownloadStep.WAITING_FOR_CONVERSION,
  DownloadStep.CONVERTING,
  DownloadStep.CONVERTING_AUDIO,
  DownloadStep.EXTRACTING_SUBTITLES,
  DownloadStep.SAVING,
  DownloadStep.WAITING_FOR_COPIES,
  DownloadStep.COPYING,
] as const

// Steps in which the job waits rather than works, so they count as idle.
const WAIT_STEPS: ReadonlySet<DownloadStep> = new Set([
  DownloadStep.WAITING_FOR_DISK,
  DownloadStep.WAITING_FOR_CONVERSION,
  DownloadStep.WAITING_FOR_COPIES,
])

type EventCase = DownloadJobEvent['details']['case']

// Events that end the running offer, and how it ended.
const OFFER_ENDERS = new Map<EventCase, OfferTimings['outcome']>([
  ['attemptFailed', 'failed'],
  ['finished', 'finished'],
  ['released', 'stopped'],
  ['requeued', 'stopped'],
  ['unavailable', 'stopped'],
  ['cancelled', 'stopped'],
])

// Events after which the job is over.
const JOB_ENDERS = new Set<EventCase>(['finished', 'unavailable', 'cancelled'])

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

const NEVER: Span = { ms: null, open: false }

// Events after which no downloader holds the job until the next claim.
const LEASE_ENDERS = new Set<EventCase>([
  'requeued',
  'released',
  'finished',
  'unavailable',
  'cancelled',
])

/**
 * Splits the log into offers: each runs from a claim, or from a next attempt the downloader
 * moved to under the same lease, until it ends.
 */
function offerRuns(events: DownloadJobEvent[]) {
  const runs: {
    events: DownloadJobEvent[]
    outcome: OfferTimings['outcome']
  }[] = []
  let open: DownloadJobEvent[] | null = null
  let leased = false
  let lastEnder: EventCase | null = null
  for (const e of events) {
    const c = e.details.case
    if (c === 'claimed') leased = true
    if (!open && (c === 'claimed' || (c === 'attemptStarted' && leased))) {
      open = []
      runs.push({ events: open, outcome: 'running' })
    }
    if (c && LEASE_ENDERS.has(c)) leased = false
    if (!open) {
      // The lease sweep fails an offer after putting it back in the queue.
      const last = runs.at(-1)
      if (c === 'attemptFailed' && lastEnder === 'requeued' && last) {
        last.outcome = 'failed'
      }
      continue
    }
    open.push(e)
    const outcome = c ? OFFER_ENDERS.get(c) : undefined
    if (outcome) {
      runs[runs.length - 1]!.outcome = outcome
      lastEnder = c ?? null
      open = null
    }
  }
  return runs
}

// The offer a run tried: the last event naming one, leaving out the racers a race started.
function runRef(
  run: DownloadJobEvent[],
  refs: Map<string, OfferRef>,
): OfferRef | undefined {
  const raced =
    run.filter((e) => e.details.case === 'attemptStarted').length > 1
  let ref: OfferRef | undefined
  for (const e of run) {
    if (raced && e.details.case === 'attemptStarted') continue
    ref = refs.get(e.id) ?? ref
  }
  return ref
}

/** Times one offer's steps from its events, ending open steps at end. */
function offerSteps(
  run: DownloadJobEvent[],
  end: number,
  running: boolean,
): OfferStepTime[] {
  const totals = new Map<OfferStepTime['step'], number>()
  const add = (step: OfferStepTime['step'], ms: number) =>
    totals.set(step, (totals.get(step) ?? 0) + Math.max(0, ms))
  let step: { step: DownloadStep; since: number } | null = null
  let storage: { since: number; until: number } | null = null
  let stallSince: number | null = null
  let stalledMs = 0

  // A wait for storage ends at its retry time, or sooner when anything else happens.
  const endStorage = (t: number) => {
    if (!storage) return
    add('storageWait', Math.min(t, storage.until) - storage.since)
    storage = null
  }
  for (const e of run) {
    const t = at(e)
    const d = e.details
    endStorage(t)
    if (d.case === 'stepChanged') {
      if (step) add(step.step, t - step.since)
      step = { step: d.value.step, since: t }
    } else if (d.case === 'storageWait') {
      const until = d.value.retryAt ? timestampMs(d.value.retryAt) : end
      storage = { since: t, until }
    } else if (d.case === 'stallStarted') {
      stallSince = t
    } else if (d.case === 'stallEnded' && stallSince !== null) {
      stalledMs += t - stallSince
      stallSince = null
    }
  }
  // A wait still before its retry time is what the job is doing now, not its step.
  const storageOpen = running && storage !== null && storage.until > end
  endStorage(end)
  if (step) add(step.step, end - step.since)
  if (stallSince !== null) stalledMs += end - stallSince
  // The step a wait for storage happened in did no work meanwhile.
  const waited = totals.get('storageWait') ?? 0
  const saving = totals.get(DownloadStep.SAVING)
  if (waited > 0 && saving !== undefined) {
    totals.set(DownloadStep.SAVING, Math.max(0, saving - waited))
  }

  const current: OfferStepTime['step'] | null = storageOpen
    ? 'storageWait'
    : running && step
      ? step.step
      : null
  const rows: OfferStepTime[] = []
  for (const s of [...TIMED_STEPS, 'storageWait' as const]) {
    const ms = totals.get(s)
    if (ms === undefined) continue
    const row: OfferStepTime = { step: s, span: { ms, open: s === current } }
    if (s === DownloadStep.DOWNLOADING && stalledMs > 0)
      row.stalledMs = stalledMs
    rows.push(row)
  }
  return rows
}

function isWait(row: OfferStepTime): boolean {
  return row.step === 'storageWait' || WAIT_STEPS.has(row.step)
}

function waitedMs(offer: OfferTimings): number {
  return offer.steps
    .filter(isWait)
    .reduce((sum, s) => sum + (s.span.ms ?? 0), 0)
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
  const ended = events.find((e) => JOB_ENDERS.has(e.details.case))
  const last = events.at(-1)
  const end = ended ? at(ended) : active ? now : last ? at(last) : now
  const running = active && !ended

  const refs = offerRefs(events)
  const offers: OfferTimings[] = offerRuns(events).map((run) => {
    const first = run.events[0]!
    const isOpen = run.outcome === 'running'
    const until = isOpen ? end : at(run.events.at(-1)!)
    return {
      ref: runRef(run.events, refs),
      outcome: run.outcome,
      span: { ms: Math.max(0, until - at(first)), open: isOpen && running },
      steps: offerSteps(run.events, until, isOpen && running),
    }
  })

  const total: Span =
    start === null ? NEVER : { ms: Math.max(0, end - start), open: running }
  const inOffers = offers.reduce((sum, o) => sum + (o.span.ms ?? 0), 0)
  const inLine = total.ms === null ? null : Math.max(0, total.ms - inOffers)
  const waitingInLine: Span = {
    ms: inLine,
    open: running && offers.every((o) => o.outcome !== 'running'),
  }
  const idle: Span = {
    ms:
      inLine === null
        ? null
        : inLine + offers.reduce((sum, o) => sum + waitedMs(o), 0),
    open:
      waitingInLine.open ||
      offers.some((o) => o.steps.some((s) => s.span.open && isWait(s))),
  }

  const servesFromLibrary = jobMode(events) === RequestMode.WHEN_READY
  const served = events.find(
    (e) =>
      e.details.case === (servesFromLibrary ? 'finished' : 'servingStarted'),
  )
  const toServe: Span =
    start === null
      ? NEVER
      : served
        ? { ms: at(served) - start, open: false }
        : { ms: active ? now - start : null, open: active }

  return {
    total,
    idle,
    waitingInLine,
    offers,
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
