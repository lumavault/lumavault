import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromMs } from '@bufbuild/protobuf/wkt'
import {
  CandidateOutcome,
  DownloadJobEventSchema,
  DownloadJobSchema,
  DownloadJobStatus,
  DownloadStep,
  RequestMode,
  RequestPriority,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { jobTimings } from '#/components/admin/cinema/sources/download-job-history'
import { describe, expect, it } from 'vitest'

type Details = MessageInitShape<typeof DownloadJobEventSchema>['details']

const T0 = Date.UTC(2026, 11, 21, 20, 0, 0)
const s = (seconds: number) => T0 + seconds * 1000

function log(entries: [number, Details][]) {
  return entries.map(([seconds, details], i) =>
    create(DownloadJobEventSchema, {
      id: String(i + 1),
      occurredAt: timestampFromMs(s(seconds)),
      details,
    }),
  )
}

const step = (value: DownloadStep): Details => ({
  case: 'stepChanged',
  value: { step: value },
})

// A When ready job saving its file, after a stall, a wait for a conversion slot, and a wait for
// storage space.
const SAVING_JOB = log([
  [
    0,
    {
      case: 'requested',
      value: { mode: RequestMode.WHEN_READY, priority: RequestPriority.LOW },
    },
  ],
  [
    1,
    {
      case: 'ranked',
      value: {
        mode: RequestMode.WHEN_READY,
        candidates: [{ verdict: { outcome: CandidateOutcome.KEPT, rank: 0 } }],
      },
    },
  ],
  [5, { case: 'claimed', value: {} }],
  [5, { case: 'attemptStarted', value: { candidateIndex: 0 } }],
  [5, step(DownloadStep.CONNECTING)],
  [7, step(DownloadStep.DOWNLOADING)],
  [10, { case: 'stallStarted', value: {} }],
  [16, { case: 'stallEnded', value: {} }],
  [30, step(DownloadStep.WAITING_FOR_CONVERSION)],
  [50, step(DownloadStep.CONVERTING)],
  [70, step(DownloadStep.CONVERTING_AUDIO)],
  [73, step(DownloadStep.EXTRACTING_SUBTITLES)],
  [75, step(DownloadStep.SAVING)],
  [
    80,
    {
      case: 'storageWait',
      value: { error: 'full', retryAt: timestampFromMs(s(85)) },
    },
  ],
])

describe('jobTimings', () => {
  it('splits a running job into idle time and its offer’s steps', () => {
    const job = create(DownloadJobSchema, {
      status: DownloadJobStatus.DOWNLOADING,
    })
    const t = jobTimings(job, SAVING_JOB, s(100))

    expect(t.total).toEqual({ ms: 100_000, open: true })
    expect(t.waitingInLine).toEqual({ ms: 5_000, open: false })
    // Waiting in line, for a conversion slot, and for storage space.
    expect(t.idle).toEqual({ ms: 30_000, open: false })
    expect(t.offers).toHaveLength(1)
    const offer = t.offers[0]!
    expect(offer.ref?.rank).toBe(0)
    expect(offer.outcome).toBe('running')
    expect(offer.span).toEqual({ ms: 95_000, open: true })
    expect(offer.steps).toEqual([
      { step: DownloadStep.CONNECTING, span: { ms: 2_000, open: false } },
      {
        step: DownloadStep.DOWNLOADING,
        span: { ms: 23_000, open: false },
        stalledMs: 6_000,
      },
      {
        step: DownloadStep.WAITING_FOR_CONVERSION,
        span: { ms: 20_000, open: false },
      },
      { step: DownloadStep.CONVERTING, span: { ms: 20_000, open: false } },
      {
        step: DownloadStep.CONVERTING_AUDIO,
        span: { ms: 3_000, open: false },
      },
      {
        step: DownloadStep.EXTRACTING_SUBTITLES,
        span: { ms: 2_000, open: false },
      },
      { step: DownloadStep.SAVING, span: { ms: 20_000, open: true } },
      { step: 'storageWait', span: { ms: 5_000, open: false } },
    ])
  })

  it('counts a paused re-download as waiting, not as making copies', () => {
    const events = [
      ...SAVING_JOB.slice(0, 5),
      ...log([
        [10, step(DownloadStep.WAITING_FOR_COPIES)],
        [20, step(DownloadStep.COPYING)],
        [50, step(DownloadStep.WAITING_FOR_COPIES)],
      ]),
    ]
    const job = create(DownloadJobSchema, {
      status: DownloadJobStatus.DOWNLOADING,
    })
    const paused = jobTimings(job, events, s(90))
    expect(paused.offers[0]!.steps.slice(-2)).toEqual([
      {
        step: DownloadStep.WAITING_FOR_COPIES,
        span: { ms: 50_000, open: true },
      },
      { step: DownloadStep.COPYING, span: { ms: 30_000, open: false } },
    ])
    // Waiting in line for 5 s, then for copies.
    expect(paused.idle).toEqual({ ms: 55_000, open: true })

    const resumed = jobTimings(
      job,
      [...events, ...log([[90, step(DownloadStep.COPYING)]])],
      s(100),
    )
    expect(resumed.offers[0]!.steps.at(-1)).toEqual({
      step: DownloadStep.COPYING,
      span: { ms: 40_000, open: true },
    })
    expect(resumed.idle).toEqual({ ms: 55_000, open: false })
  })

  it('counts the time a job sits back in the queue as idle, and stops at the end', () => {
    const events = [
      ...SAVING_JOB.slice(0, 5),
      ...log([
        [8, { case: 'requeued', value: { leaseExpirations: 1 } }],
        [20, { case: 'claimed', value: {} }],
        [20, step(DownloadStep.SAVING)],
        [30, { case: 'finished', value: { candidateIndex: 0 } }],
        [60, { case: 'firstFrame', value: { firstFrameMs: 900 } }],
      ]),
    ]
    const job = create(DownloadJobSchema, { status: DownloadJobStatus.READY })
    const t = jobTimings(job, events, s(500))

    expect(t.total).toEqual({ ms: 30_000, open: false })
    expect(t.offers.map((o) => [o.outcome, o.span.ms])).toEqual([
      ['stopped', 3_000],
      ['finished', 10_000],
    ])
    // Before the first claim, then back in the queue from 8 s to 20 s.
    expect(t.waitingInLine.ms).toBe(17_000)
    expect(t.idle.ms).toBe(17_000)
    expect(t.toServe.ms).toBe(30_000)
  })

  it('marks a wait for storage still before its retry time as in progress', () => {
    const job = create(DownloadJobSchema, {
      status: DownloadJobStatus.DOWNLOADING,
    })
    const t = jobTimings(job, SAVING_JOB, s(83))
    const steps = t.offers[0]!.steps
    expect(steps.at(-2)).toEqual({
      step: DownloadStep.SAVING,
      span: { ms: 5_000, open: false },
    })
    expect(steps.at(-1)).toEqual({
      step: 'storageWait',
      span: { ms: 3_000, open: true },
    })
    expect(t.idle.open).toBe(true)
  })

  it('counts the queue after the lease sweep fails an offer as waiting in line', () => {
    const events = [
      ...SAVING_JOB.slice(0, 5),
      ...log([
        [8, { case: 'requeued', value: { leaseExpirations: 3 } }],
        [8, { case: 'attemptFailed', value: { candidateIndex: 0 } }],
        [8, { case: 'attemptStarted', value: { candidateIndex: 1 } }],
        [50, { case: 'claimed', value: {} }],
        [50, step(DownloadStep.CONNECTING)],
      ]),
    ]
    const job = create(DownloadJobSchema, {
      status: DownloadJobStatus.DOWNLOADING,
    })
    const t = jobTimings(job, events, s(60))

    expect(t.offers.map((o) => [o.outcome, o.span.ms])).toEqual([
      ['failed', 3_000],
      ['running', 10_000],
    ])
    // Before the first claim, then from the sweep at 8 s to the claim at 50 s.
    expect(t.waitingInLine).toEqual({ ms: 47_000, open: false })
  })
})
