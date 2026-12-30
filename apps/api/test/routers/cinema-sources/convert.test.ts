import { create, toJson } from '@bufbuild/protobuf'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  ConversionProgressSchema,
  CopyKind,
  CopyProgressSchema,
  DownloaderStatusSchema,
  DownloadJobSchema,
  DownloadJobStatsSchema,
  DownloadStep,
  MyRequestSchema,
  RequestStatus,
  TitleDownloadStatsSchema,
  TitleRequestStatusSchema,
  ViewerStep,
  WatchDownloadStatsResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { DownloadJobRow } from '#/data/cinema/download-job/types.js'
import type { MyRequestItem } from '#/data/cinema/request/types.js'
import {
  conversionProgressFromWire,
  copyProgressFromWire,
  downloaderStatusFromWire,
  downloadJobEventToWire,
  downloadJobStatsFromWire,
  downloadJobToWire,
  downloadStatsToWire,
  downloadStepFromWire,
  downloadStepToWire,
  myRequestToWire,
  titleDownloadStatsToWire,
  titleRequestStatusToWire,
  viewerStepFor,
  type DownloaderStatusValue,
  type DownloadJobStatsValue,
  type LiveJobStats,
} from '#/routers/cinema-sources/convert.js'
import { describe, expect, it } from 'vitest'

const MOVIE = { kind: 'movie', tmdbMovieId: 603 } as const
const NEWEST_AT = new Date('2026-12-06T10:00:00Z')

function jobRow(overrides: Partial<DownloadJobRow>): DownloadJobRow {
  return {
    id: 'job-1',
    tmdbMovieId: 603,
    tmdbSeriesId: null,
    seasonNumber: null,
    episodeNumber: null,
    displayTitle: 'The Matrix',
    episodeTitle: null,
    posterPath: null,
    stillPath: null,
    kind: 'request',
    priority: 'high',
    status: 'downloading',
    candidates: null,
    targetPreset: null,
    originalLanguage: null,
    audioLanguage: null,
    requestedAudioLanguage: null,
    redownloadReason: null,
    whenAudioMissing: 'fall_back_to_english',
    audioCheck: true,
    attempts: 0,
    leaseExpirations: 0,
    rankFailures: 0,
    nextRankAt: null,
    releaseAt: null,
    firstOfferedAt: null,
    lastCheckedAt: null,
    checkNowPressedAt: null,
    downloadedBytes: 250n,
    totalBytes: 1000n,
    copyTicketBytes: 0n,
    error: null,
    downloaderStep: 'downloading',
    mode: 'when_ready',
    raceWinner: null,
    servingStartedAt: null,
    stalledAt: null,
    waitReason: null,
    waitingSince: null,
    notBefore: null,
    leaseToken: null,
    leaseExpiresAt: null,
    mediaFileId: null,
    createdAt: NEWEST_AT,
    updatedAt: NEWEST_AT,
    ...overrides,
  }
}

function torrentLive(): LiveJobStats & { stats: DownloadJobStatsValue } {
  return {
    stats: {
      bytesPerSecond: 2_000_000,
      averageBytesPerSecond: 1_500_000,
      secondsLeft: 90,
      swarm: {
        piecesDone: 10,
        piecesTotal: 40,
        connectedSeeders: 3,
        activePeers: 7,
        knownPeers: 50,
        peersShared: true,
      },
    },
    speedHistory: {
      bytesPerSecond: [1_000_000, 2_000_000],
      newestAt: NEWEST_AT,
    },
    conversion: null,
    copy: null,
    saving: null,
  }
}

function convertingLive(): LiveJobStats {
  return {
    stats: null,
    speedHistory: { bytesPerSecond: [], newestAt: null },
    conversion: { percent: 42, secondsLeft: 3_900 },
    copy: null,
    saving: null,
  }
}

const STATUS: DownloaderStatusValue = {
  vpnCountry: 'Netherlands',
  vpnServer: 'nl-ams-01',
  publicIp: '203.0.113.7',
  diskTotalBytes: 1_000_000_000_000n,
  diskFreeBytes: 400_000_000_000n,
  diskUnwrittenBytes: 5_000_000_000n,
  diskFloorBytes: 50_000_000_000n,
  slotsInUse: 2,
  slotCount: 6,
  conversionsRunning: 1,
  conversionsWaiting: 2,
  oldestConversionWaitSeconds: 40,
  copyQueue: [],
}

function codeOf(fn: () => unknown): Code | 'ok' {
  try {
    fn()
    return 'ok'
  } catch (err) {
    return ConnectError.from(err).code
  }
}

describe('downloadJobStatsFromWire', () => {
  it('returns null when the report carries no stats', () => {
    expect(downloadJobStatsFromWire(undefined)).toBeNull()
  })

  it('reads torrent stats with their swarm', () => {
    const wire = create(DownloadJobStatsSchema, {
      bytesPerSecond: 2_000_000n,
      averageBytesPerSecond: 1_500_000n,
      secondsLeft: 90,
      swarm: torrentLive().stats.swarm!,
    })
    expect(downloadJobStatsFromWire(wire)).toEqual(torrentLive().stats)
  })

  it('reads HTTPS stats with no swarm and no time left', () => {
    const wire = create(DownloadJobStatsSchema, { bytesPerSecond: 10n })
    expect(downloadJobStatsFromWire(wire)).toEqual({
      bytesPerSecond: 10,
      averageBytesPerSecond: 0,
      secondsLeft: null,
      swarm: null,
    })
  })

  it('rejects more pieces done than the file has', () => {
    const wire = create(DownloadJobStatsSchema, {
      swarm: { piecesDone: 41, piecesTotal: 40 },
    })
    expect(codeOf(() => downloadJobStatsFromWire(wire))).toBe(
      Code.InvalidArgument,
    )
  })

  it('rejects a speed too large to hold exactly', () => {
    const wire = create(DownloadJobStatsSchema, {
      bytesPerSecond: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
    })
    expect(codeOf(() => downloadJobStatsFromWire(wire))).toBe(
      Code.InvalidArgument,
    )
  })
})

describe('conversionProgressFromWire', () => {
  it('returns null when the report carries no conversion progress', () => {
    expect(conversionProgressFromWire(undefined)).toBeNull()
  })

  it('reads the percent and time left, which stays unset until known', () => {
    expect(
      conversionProgressFromWire(
        create(ConversionProgressSchema, { percent: 42, secondsLeft: 3_900 }),
      ),
    ).toEqual({ percent: 42, secondsLeft: 3_900 })
    expect(
      conversionProgressFromWire(create(ConversionProgressSchema, {})),
    ).toEqual({ percent: 0, secondsLeft: null })
  })

  it('rejects a percent over 100', () => {
    const wire = create(ConversionProgressSchema, { percent: 101 })
    expect(codeOf(() => conversionProgressFromWire(wire))).toBe(
      Code.InvalidArgument,
    )
  })
})

describe('copyProgressFromWire', () => {
  it('reads the copy kind, percent and time left', () => {
    expect(copyProgressFromWire(undefined)).toBeNull()
    expect(
      copyProgressFromWire(
        create(CopyProgressSchema, { kind: CopyKind.H264_720P, percent: 30 }),
      ),
    ).toEqual({ kind: 'h264_720p', percent: 30, secondsLeft: null })
  })

  it('rejects an unset kind or a percent over 100', () => {
    expect(
      codeOf(() =>
        copyProgressFromWire(create(CopyProgressSchema, { percent: 1 })),
      ),
    ).toBe(Code.InvalidArgument)
    expect(
      codeOf(() =>
        copyProgressFromWire(
          create(CopyProgressSchema, {
            kind: CopyKind.H264_720P,
            percent: 101,
          }),
        ),
      ),
    ).toBe(Code.InvalidArgument)
  })
})

describe('downloaderStatusFromWire', () => {
  it('returns null when the request carries no status', () => {
    expect(downloaderStatusFromWire(undefined, [])).toBeNull()
  })

  it('reads every field', () => {
    expect(
      downloaderStatusFromWire(
        create(DownloaderStatusSchema, { ...STATUS, copyQueue: [] }),
        [],
      ),
    ).toEqual(STATUS)
  })
})

describe('downloadStatsToWire', () => {
  it('carries each job with its history plus the downloader status', () => {
    const wire = create(
      WatchDownloadStatsResponseSchema,
      downloadStatsToWire([{ jobId: 'job-1', ...torrentLive() }], STATUS),
    )
    expect(wire.jobs).toHaveLength(1)
    const job = wire.jobs[0]
    expect(job?.jobId).toBe('job-1')
    expect(job?.stats?.bytesPerSecond).toBe(2_000_000n)
    expect(job?.stats?.secondsLeft).toBe(90)
    expect(job?.stats?.swarm?.activePeers).toBe(7)
    expect(job?.stats?.swarm?.peersShared).toBe(true)
    expect(job?.speedHistory?.bytesPerSecond).toEqual([1_000_000n, 2_000_000n])
    expect(job?.speedHistory?.newestAt?.seconds).toBe(
      BigInt(NEWEST_AT.getTime() / 1000),
    )
    expect(wire.downloader?.publicIp).toBe('203.0.113.7')
    expect(wire.downloader?.diskFloorBytes).toBe(50_000_000_000n)
  })

  it('carries a converting job with its progress and no stats', () => {
    const wire = create(
      WatchDownloadStatsResponseSchema,
      downloadStatsToWire([{ jobId: 'job-1', ...convertingLive() }], null),
    )
    expect(wire.jobs[0]?.stats).toBeUndefined()
    expect(wire.jobs[0]?.conversion?.percent).toBe(42)
    expect(wire.jobs[0]?.conversion?.secondsLeft).toBe(3_900)
  })

  it('carries a copying job with its copy progress', () => {
    const wire = create(
      WatchDownloadStatsResponseSchema,
      downloadStatsToWire(
        [
          {
            jobId: 'job-1',
            ...convertingLive(),
            conversion: null,
            copy: { kind: 'h264_480p', percent: 5, secondsLeft: null },
          },
        ],
        null,
      ),
    )
    expect(wire.jobs[0]?.conversion).toBeUndefined()
    expect(wire.jobs[0]?.copy).toMatchObject({
      kind: CopyKind.H264_480P,
      percent: 5,
    })
    expect(wire.jobs[0]?.copy?.secondsLeft).toBeUndefined()
  })

  it('leaves the downloader unset and history time unset when empty', () => {
    const live = torrentLive()
    live.stats.swarm = null
    live.speedHistory = { bytesPerSecond: [], newestAt: null }
    const wire = create(
      WatchDownloadStatsResponseSchema,
      downloadStatsToWire([{ jobId: 'job-1', ...live }], null),
    )
    expect(wire.downloader).toBeUndefined()
    expect(wire.jobs[0]?.stats?.swarm).toBeUndefined()
    expect(wire.jobs[0]?.speedHistory?.newestAt).toBeUndefined()
  })
})

describe('titleDownloadStatsToWire', () => {
  it('shows a downloading torrent as speed and connected sources only', () => {
    const wire = create(
      TitleDownloadStatsSchema,
      titleDownloadStatsToWire(MOVIE, jobRow({}), torrentLive(), 4),
    )
    expect(wire.step).toBe(ViewerStep.DOWNLOADING)
    expect(wire.percent).toBe(25)
    expect(wire.placeInLine).toBeUndefined()
    expect(wire.live?.bytesPerSecond).toBe(2_000_000n)
    expect(wire.live?.secondsLeft).toBe(90)
    expect(wire.live?.connectedSources).toBe(7)
    expect(wire.live?.speedHistory?.bytesPerSecond).toHaveLength(2)
    // Nothing beyond the viewer fields reaches the wire.
    const json = toJson(TitleDownloadStatsSchema, wire) as Record<
      string,
      Record<string, unknown>
    >
    expect(Object.keys(json).sort()).toEqual([
      'live',
      'percent',
      'step',
      'target',
    ])
    expect(Object.keys(json.live ?? {}).sort()).toEqual([
      'bytesPerSecond',
      'connectedSources',
      'secondsLeft',
      'speedHistory',
    ])
  })

  it('counts an HTTPS download as one connected source', () => {
    const live = torrentLive()
    live.stats.swarm = null
    const wire = create(
      TitleDownloadStatsSchema,
      titleDownloadStatsToWire(MOVIE, jobRow({}), live, null),
    )
    expect(wire.live?.connectedSources).toBe(1)
  })

  it('shows place in line while queued and no live stats', () => {
    const wire = create(
      TitleDownloadStatsSchema,
      titleDownloadStatsToWire(
        MOVIE,
        jobRow({ status: 'queued', downloaderStep: null }),
        torrentLive(),
        3,
      ),
    )
    expect(wire.step).toBe(ViewerStep.FINDING_A_COPY)
    expect(wire.placeInLine).toBe(3)
    expect(wire.live).toBeUndefined()
  })

  it('keeps conversion progress from viewers, who see Finishing up', () => {
    const wire = create(
      TitleDownloadStatsSchema,
      titleDownloadStatsToWire(
        MOVIE,
        jobRow({ downloaderStep: 'converting' }),
        convertingLive(),
        null,
      ),
    )
    expect(wire.step).toBe(ViewerStep.FINISHING_UP)
    expect(wire.live).toBeUndefined()
  })

  it('leaves live stats unset for a downloading job with none yet', () => {
    const wire = create(
      TitleDownloadStatsSchema,
      titleDownloadStatsToWire(
        MOVIE,
        jobRow({ downloaderStep: 'connecting' }),
        null,
        null,
      ),
    )
    expect(wire.step).toBe(ViewerStep.CONNECTING)
    expect(wire.live).toBeUndefined()
  })

  it('leaves the step unset for a title that is not requested', () => {
    const wire = create(
      TitleDownloadStatsSchema,
      titleDownloadStatsToWire(MOVIE, undefined, null, null),
    )
    expect(wire.step).toBe(ViewerStep.UNSPECIFIED)
    expect(wire.percent).toBeUndefined()
    expect(wire.target?.target).toEqual({ case: 'tmdbMovieId', value: 603 })
  })
})

describe('waiting for release', () => {
  const EPISODE = {
    kind: 'episode',
    tmdbSeriesId: 1399,
    seasonNumber: 8,
    episodeNumber: 6,
  } as const
  // Searching starts 00:00 UTC the day before the air date.
  const releaseAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
  const airDate = new Date(releaseAt.getTime() + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
  const waiting = jobRow({
    tmdbMovieId: null,
    tmdbSeriesId: 1399,
    seasonNumber: 8,
    episodeNumber: 6,
    displayTitle: 'Show S08E06',
    status: 'queued',
    downloaderStep: null,
    releaseAt,
  })

  it('shows Waiting for release and the air date on the request status', () => {
    const wire = create(
      TitleRequestStatusSchema,
      titleRequestStatusToWire(EPISODE, false, waiting),
    )
    expect(wire.step).toBe(ViewerStep.WAITING_FOR_RELEASE)
    expect(wire.airDate).toBe(airDate)
  })

  it("shows the air date on the viewer's own request", () => {
    const item: MyRequestItem = {
      request: {
        id: 'req-1',
        userId: 'user-1',
        jobId: waiting.id,
        priority: 'high',
        mode: 'when_ready',
        autoQueued: false,
        createdAt: NEWEST_AT,
      },
      job: waiting,
      libraryId: null,
      finished: false,
    }
    const wire = create(
      MyRequestSchema,
      myRequestToWire(item, () => ''),
    )
    expect(wire.step).toBe(ViewerStep.WAITING_FOR_RELEASE)
    expect(wire.airDate).toBe(airDate)
  })

  it('leaves the air date empty once a Play now job is released', () => {
    const released = {
      ...waiting,
      mode: 'asap' as const,
      releaseAt: new Date(Date.now() - 60_000),
    }
    const wire = create(
      TitleRequestStatusSchema,
      titleRequestStatusToWire(EPISODE, false, released),
    )
    expect(wire.step).toBe(ViewerStep.FINDING_A_COPY)
    expect(wire.airDate).toBe('')
  })

  it('tells a viewer with no request that someone else waits', () => {
    const wire = create(
      TitleRequestStatusSchema,
      titleRequestStatusToWire(EPISODE, false, undefined, undefined, '', true),
    )
    expect(wire.status).toBe(RequestStatus.NOT_REQUESTED)
    expect(wire.step).toBe(ViewerStep.UNSPECIFIED)
    expect(wire.othersWaiting).toBe(true)
  })

  it('shows Waiting for release ahead of Low storage', () => {
    expect(viewerStepFor({ ...waiting, waitReason: 'low_storage' })).toBe(
      ViewerStep.WAITING_FOR_RELEASE,
    )
  })
})

describe('looking for release', () => {
  const EPISODE = {
    kind: 'episode',
    tmdbSeriesId: 1399,
    seasonNumber: 8,
    episodeNumber: 6,
  } as const
  const now = new Date()
  const lastCheckedAt = new Date(now.getTime() - 10 * 60_000)
  const nextRankAt = new Date(now.getTime() + 20 * 60_000)
  // Released an hour ago, so the air date is tomorrow in UTC or today.
  const releaseAt = new Date(now.getTime() - 60 * 60_000)
  const airDate = new Date(releaseAt.getTime() + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
  const looking = jobRow({
    tmdbMovieId: null,
    tmdbSeriesId: 1399,
    seasonNumber: 8,
    episodeNumber: 6,
    displayTitle: 'Show S08E06',
    status: 'queued',
    downloaderStep: null,
    releaseAt,
    lastCheckedAt,
    nextRankAt,
  })

  it('shows Looking for release, the air date and both check times on the request status', () => {
    const wire = create(
      TitleRequestStatusSchema,
      titleRequestStatusToWire(EPISODE, false, looking),
    )
    expect(wire.step).toBe(ViewerStep.LOOKING_FOR_RELEASE)
    expect(wire.airDate).toBe(airDate)
    expect(timestampDate(wire.lastCheckedAt!)).toEqual(lastCheckedAt)
    expect(timestampDate(wire.nextCheckAt!)).toEqual(nextRankAt)
  })

  it("shows both check times on the viewer's own request", () => {
    const item: MyRequestItem = {
      request: {
        id: 'req-1',
        userId: 'user-1',
        jobId: looking.id,
        priority: 'high',
        mode: 'when_ready',
        autoQueued: false,
        createdAt: NEWEST_AT,
      },
      job: looking,
      libraryId: null,
      finished: false,
    }
    const wire = create(
      MyRequestSchema,
      myRequestToWire(item, () => ''),
    )
    expect(wire.step).toBe(ViewerStep.LOOKING_FOR_RELEASE)
    expect(wire.airDate).toBe(airDate)
    expect(timestampDate(wire.lastCheckedAt!)).toEqual(lastCheckedAt)
    expect(timestampDate(wire.nextCheckAt!)).toEqual(nextRankAt)
  })

  it('drops the air date once it has passed in UTC', () => {
    const job = {
      ...looking,
      releaseAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000),
    }
    const wire = create(
      TitleRequestStatusSchema,
      titleRequestStatusToWire(EPISODE, false, job),
    )
    expect(wire.step).toBe(ViewerStep.LOOKING_FOR_RELEASE)
    expect(wire.airDate).toBe('')
  })

  it('is Finding a copy without check times after the 14 days', () => {
    const job = {
      ...looking,
      releaseAt: new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000),
    }
    const wire = create(
      TitleRequestStatusSchema,
      titleRequestStatusToWire(EPISODE, false, job),
    )
    expect(wire.step).toBe(ViewerStep.FINDING_A_COPY)
    expect(wire.lastCheckedAt).toBeUndefined()
    expect(wire.nextCheckAt).toBeUndefined()
  })

  it('is Waiting in line once candidates are chosen', () => {
    const job = {
      ...looking,
      nextRankAt: null,
      candidates: [
        {
          sourceId: 's',
          sourceName: 'Good',
          streamTitle: 'Show S08E06 1080p',
          transport: 'https' as const,
          httpsUrl: 'https://cdn.example/e.mp4',
        },
      ],
    }
    expect(viewerStepFor(job)).toBe(ViewerStep.WAITING_IN_LINE)
  })

  it('stays Low storage while a released job waits for storage', () => {
    const held = {
      ...looking,
      waitReason: 'low_storage' as const,
      waitingSince: now,
    }
    expect(viewerStepFor(held)).toBe(ViewerStep.LOW_STORAGE)
    expect(
      create(DownloadJobSchema, downloadJobToWire(held)).lookingForRelease,
    ).toBe(false)
  })

  it("marks the Portal's job and sends both check times", () => {
    const wire = create(DownloadJobSchema, downloadJobToWire(looking))
    expect(wire.lookingForRelease).toBe(true)
    expect(timestampDate(wire.lastCheckedAt!)).toEqual(lastCheckedAt)
    expect(timestampDate(wire.nextCheckAt!)).toEqual(nextRankAt)
  })

  it('sends the Portal only the last check once a job has candidates', () => {
    const wire = create(
      DownloadJobSchema,
      downloadJobToWire({ ...looking, status: 'downloading' }),
    )
    expect(wire.lookingForRelease).toBe(false)
    expect(timestampDate(wire.lastCheckedAt!)).toEqual(lastCheckedAt)
    expect(wire.nextCheckAt).toBeUndefined()
  })
})

describe('waiting for disk', () => {
  it('round-trips the step between the wire and storage', () => {
    expect(downloadStepFromWire(DownloadStep.WAITING_FOR_DISK)).toBe(
      'waiting_for_disk',
    )
    expect(downloadStepToWire('waiting_for_disk')).toBe(
      DownloadStep.WAITING_FOR_DISK,
    )
  })

  it('shows viewers Waiting for space', () => {
    expect(viewerStepFor(jobRow({ downloaderStep: 'waiting_for_disk' }))).toBe(
      ViewerStep.WAITING_FOR_SPACE,
    )
  })
})

describe('conversion steps', () => {
  it.each([
    ['waiting_for_conversion', DownloadStep.WAITING_FOR_CONVERSION],
    ['converting_audio', DownloadStep.CONVERTING_AUDIO],
    ['extracting_subtitles', DownloadStep.EXTRACTING_SUBTITLES],
  ] as const)(
    'round-trips %s and shows viewers Finishing up',
    (value, wire) => {
      expect(downloadStepFromWire(wire)).toBe(value)
      expect(downloadStepToWire(value)).toBe(wire)
      expect(viewerStepFor(jobRow({ downloaderStep: value }))).toBe(
        ViewerStep.FINISHING_UP,
      )
    },
  )
})

describe('copying', () => {
  it.each([
    ['copying', DownloadStep.COPYING],
    ['waiting_for_copies', DownloadStep.WAITING_FOR_COPIES],
  ] as const)(
    'round-trips %s and shows viewers Finishing up',
    (value, wire) => {
      expect(downloadStepFromWire(wire)).toBe(value)
      expect(downloadStepToWire(value)).toBe(wire)
      expect(viewerStepFor(jobRow({ downloaderStep: value }))).toBe(
        ViewerStep.FINISHING_UP,
      )
    },
  )

  it('stops showing Low storage once a copy gave up waiting', () => {
    const waited = {
      status: 'downloading' as const,
      downloaderStep: 'copying' as const,
      waitReason: 'low_storage' as const,
      waitingSince: NEWEST_AT,
    }
    expect(viewerStepFor(jobRow({ ...waited, notBefore: NEWEST_AT }))).toBe(
      ViewerStep.LOW_STORAGE,
    )
    expect(viewerStepFor(jobRow({ ...waited, notBefore: null }))).toBe(
      ViewerStep.FINISHING_UP,
    )
  })
})

describe('downloadJobEventToWire', () => {
  it('opens a serving started event stored with the old relay format', () => {
    const wire = downloadJobEventToWire({
      event: {
        id: 7,
        jobId: 'job-1',
        kind: 'serving_started',
        details: { format: 'RELAY_STREAM_FORMAT_FILE' },
        userId: null,
        occurredAt: NEWEST_AT,
      },
      user: null,
    })
    expect(wire.details?.case).toBe('servingStarted')
  })
})
