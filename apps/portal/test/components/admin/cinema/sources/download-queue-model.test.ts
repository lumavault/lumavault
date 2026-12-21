import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromMs } from '@bufbuild/protobuf/wkt'
import { CatalogKind } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  DownloadJobEventSchema,
  DownloadJobKind,
  DownloadJobSchema,
  DownloadJobStatus,
  LiveDownloadJobSchema,
  RequestMode,
  RequestPriority,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { DEFAULT_WORKER_SLOTS } from '#/components/admin/cinema/sources/constants'
import {
  buildQueueTiers,
  buildWorkerSlots,
  catalogLookupForJob,
  classifyQueueTier,
  EMPTY_ENRICHMENT,
  groupQueuedByTitle,
  runningJobPercent,
  summarizeJobEvents,
  type EnrichedJob,
} from '#/components/admin/cinema/sources/download-queue-model'
import { describe, expect, it } from 'vitest'

const T0 = Date.UTC(2026, 11, 3, 20, 0, 0)

function makeJob(init: MessageInitShape<typeof DownloadJobSchema>) {
  return create(DownloadJobSchema, init)
}

function makeEvent(init: MessageInitShape<typeof DownloadJobEventSchema>) {
  return create(DownloadJobEventSchema, init)
}

function enriched(
  init: MessageInitShape<typeof DownloadJobSchema>,
  events?: MessageInitShape<typeof DownloadJobEventSchema>[],
): EnrichedJob {
  return {
    job: makeJob(init),
    enrichment: events
      ? summarizeJobEvents(events.map(makeEvent))
      : EMPTY_ENRICHMENT,
    artwork: null,
  }
}

describe('download-queue-model', () => {
  it("classifies jobs into S/A/B/C/D/E tiers and keeps the server's claim order", () => {
    const redownload = enriched({
      id: 'job-redownload',
      displayTitle: 'Stored Movie (2001)',
      kind: DownloadJobKind.REDOWNLOAD,
      priority: RequestPriority.LOW,
      status: DownloadJobStatus.QUEUED,
      createdAt: timestampFromMs(T0 - 1000),
    })
    const upgrade = enriched(
      {
        id: 'job-upgrade',
        displayTitle: 'Old Movie (1999)',
        kind: DownloadJobKind.UPGRADE,
        priority: RequestPriority.HIGH,
        status: DownloadJobStatus.QUEUED,
        createdAt: timestampFromMs(T0),
      },
      [
        {
          id: '1',
          details: { case: 'ranked', value: { mode: RequestMode.WHEN_READY } },
        },
      ],
    )
    const low = enriched(
      {
        id: 'job-low',
        displayTitle: 'Low Title',
        priority: RequestPriority.LOW,
        status: DownloadJobStatus.QUEUED,
        createdAt: timestampFromMs(T0 + 1000),
      },
      [
        {
          id: '2',
          userName: 'Ada',
          details: {
            case: 'requested',
            value: {
              mode: RequestMode.WHEN_READY,
              priority: RequestPriority.LOW,
            },
          },
        },
      ],
    )
    const highOlder = enriched(
      {
        id: 'job-high-1',
        displayTitle: 'High Older',
        priority: RequestPriority.HIGH,
        status: DownloadJobStatus.QUEUED,
        createdAt: timestampFromMs(T0 + 2000),
      },
      [
        {
          id: '3',
          userName: 'Ada',
          details: {
            case: 'requested',
            value: {
              mode: RequestMode.WHEN_READY,
              priority: RequestPriority.HIGH,
            },
          },
        },
      ],
    )
    const highNewer = enriched(
      {
        id: 'job-high-2',
        displayTitle: 'High Newer',
        priority: RequestPriority.HIGH,
        status: DownloadJobStatus.QUEUED,
        createdAt: timestampFromMs(T0 + 5000),
      },
      [
        {
          id: '4',
          userName: 'Grace',
          details: {
            case: 'requested',
            value: {
              mode: RequestMode.WHEN_READY,
              priority: RequestPriority.HIGH,
            },
          },
        },
      ],
    )
    const playNow = enriched(
      {
        id: 'job-asap',
        displayTitle: 'Arrival (2016)',
        priority: RequestPriority.MEDIUM,
        status: DownloadJobStatus.QUEUED,
        createdAt: timestampFromMs(T0 + 9000),
      },
      [
        {
          id: '5',
          userName: 'Ada',
          details: {
            case: 'requested',
            value: {
              mode: RequestMode.ASAP,
              priority: RequestPriority.MEDIUM,
            },
          },
        },
      ],
    )

    expect(classifyQueueTier(playNow.job, playNow.enrichment)).toBe('instant')
    expect(classifyQueueTier(upgrade.job, upgrade.enrichment)).toBe('upgrade')
    expect(classifyQueueTier(redownload.job, redownload.enrichment)).toBe(
      'redownload',
    )

    // The server lists the queue in claim order.
    const tiers = buildQueueTiers([
      playNow,
      highOlder,
      highNewer,
      low,
      upgrade,
      redownload,
    ])
    const byKey = new Map(tiers.map((group) => [group.tier.key, group.items]))

    expect(
      byKey.get('instant')?.map((item) => [item.job.id, item.queuePosition]),
    ).toEqual([['job-asap', 1]])
    expect(
      byKey.get('high')?.map((item) => [item.job.id, item.queuePosition]),
    ).toEqual([
      ['job-high-1', 2],
      ['job-high-2', 3],
    ])
    expect(byKey.get('medium')).toEqual([])
    expect(
      byKey.get('low')?.map((item) => [item.job.id, item.queuePosition]),
    ).toEqual([['job-low', 4]])
    expect(
      byKey.get('upgrade')?.map((item) => [item.job.id, item.queuePosition]),
    ).toEqual([['job-upgrade', 5]])
    expect(
      byKey.get('redownload')?.map((item) => [item.job.id, item.queuePosition]),
    ).toEqual([['job-redownload', 6]])
  })

  it('never places a job in an earlier tier than the job ahead of it', () => {
    const job = (
      id: string,
      priority: RequestPriority,
      events?: MessageInitShape<typeof DownloadJobEventSchema>[],
      kind?: DownloadJobKind,
    ) =>
      enriched(
        {
          id,
          displayTitle: id,
          kind,
          priority,
          status: DownloadJobStatus.QUEUED,
          createdAt: timestampFromMs(T0),
        },
        events,
      )
    // An upgrade, then a job whose events were never loaded.
    const upgrade = job(
      'job-upgrade',
      RequestPriority.LOW,
      undefined,
      DownloadJobKind.UPGRADE,
    )
    const unloaded = job('job-unloaded', RequestPriority.HIGH)

    const tiers = buildQueueTiers([upgrade, unloaded])
    expect(
      tiers
        .find((group) => group.tier.key === 'upgrade')
        ?.items.map((item) => [item.job.id, item.queuePosition]),
    ).toEqual([
      ['job-upgrade', 1],
      ['job-unloaded', 2],
    ])
  })

  it('groups a tier by title: episodes of one series together, movies alone', () => {
    const episode = (id: string, tmdbSeriesId: number, episodeNumber: number) =>
      enriched({
        id,
        target: {
          target: {
            case: 'episode',
            value: { tmdbSeriesId, seasonNumber: 1, episodeNumber },
          },
        },
        displayTitle: `Show ${tmdbSeriesId} S01E0${episodeNumber}`,
        priority: RequestPriority.MEDIUM,
        status: DownloadJobStatus.QUEUED,
        createdAt: timestampFromMs(T0 + episodeNumber * 1000),
      })
    const movie = enriched({
      id: 'job-movie',
      target: { target: { case: 'tmdbMovieId', value: 7 } },
      displayTitle: 'Heat (1995)',
      priority: RequestPriority.MEDIUM,
      status: DownloadJobStatus.QUEUED,
      createdAt: timestampFromMs(T0 + 2500),
    })
    const medium = buildQueueTiers([
      episode('a1', 1, 1),
      episode('b2', 2, 2),
      movie,
      episode('a3', 1, 3),
    ]).find((group) => group.tier.key === 'medium')!

    const groups = groupQueuedByTitle(medium.items)
    expect(
      groups.map((group) => [
        group.title,
        group.items.map((entry) => entry.queuePosition),
      ]),
    ).toEqual([
      ['Show 1', [1, 4]],
      ['Show 2', [2]],
      ['Heat (1995)', [3]],
    ])
  })

  it('builds stable worker slots with idle capacity', () => {
    const first = enriched({
      id: 'job-1',
      displayTitle: 'First',
      status: DownloadJobStatus.DOWNLOADING,
      createdAt: timestampFromMs(T0 + 2000),
    })
    const second = enriched({
      id: 'job-2',
      displayTitle: 'Second',
      status: DownloadJobStatus.DOWNLOADING,
      createdAt: timestampFromMs(T0 + 1000),
    })

    const slots = buildWorkerSlots([first, second])
    expect(slots).toHaveLength(DEFAULT_WORKER_SLOTS)
    expect(slots[0]?.job?.job.id).toBe('job-2')
    expect(slots[1]?.job?.job.id).toBe('job-1')
    expect(slots[2]?.job).toBeNull()
  })

  it('derives clean TMDB catalog lookups for movies and episodes', () => {
    const movie = makeJob({
      id: 'm1',
      displayTitle: 'Arrival (2016)',
      target: { target: { case: 'tmdbMovieId', value: 329865 } },
    })
    const episode = makeJob({
      id: 'e1',
      displayTitle: 'The Bear S01E02',
      target: {
        target: {
          case: 'episode',
          value: { tmdbSeriesId: 136315, seasonNumber: 1, episodeNumber: 2 },
        },
      },
    })

    expect(catalogLookupForJob(movie)).toEqual({
      key: 'movie:329865',
      query: 'Arrival',
      kind: CatalogKind.MOVIE,
      tmdbId: 329865,
    })
    expect(catalogLookupForJob(episode)).toEqual({
      key: 'series:136315',
      query: 'The Bear',
      kind: CatalogKind.SERIES,
      tmdbId: 136315,
    })
  })

  it('shows a running job by its conversion while that reports, otherwise by its download', () => {
    const job = makeJob({ downloadedBytes: 400n, totalBytes: 400n })
    const converting = create(LiveDownloadJobSchema, {
      jobId: job.id,
      conversion: { percent: 42 },
    })
    expect(runningJobPercent(job, converting)).toBe(42)
    expect(
      runningJobPercent(job, create(LiveDownloadJobSchema, { jobId: job.id })),
    ).toBe(100)
    expect(runningJobPercent(job, undefined)).toBe(100)
    expect(runningJobPercent(makeJob({}), undefined)).toBeNull()
  })
})
