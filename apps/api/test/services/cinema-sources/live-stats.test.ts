import type {
  DownloaderStatusValue,
  LiveJobReport,
} from '#/routers/cinema-sources/convert.js'
import { createLiveStatsStore } from '#/services/cinema-sources/index.js'
import { describe, expect, it } from 'vitest'

const JOB = 'job-1'
const LEASE = {
  leaseToken: 'lease-1',
  leaseExpiresAt: new Date(60 * 60 * 1000),
}

function stats(bytesPerSecond: number): LiveJobReport {
  return {
    stats: {
      bytesPerSecond,
      averageBytesPerSecond: bytesPerSecond,
      secondsLeft: 60,
      swarm: null,
    },
    conversion: null,
    copy: null,
    saving: null,
  }
}

function converting(percent: number): LiveJobReport {
  return {
    stats: null,
    conversion: { percent, secondsLeft: 120 },
    copy: null,
    saving: null,
  }
}

const STATUS: DownloaderStatusValue = {
  vpnCountry: 'NL',
  vpnServer: 'nl-1',
  publicIp: '203.0.113.7',
  diskTotalBytes: 100n,
  diskFreeBytes: 50n,
  diskUnwrittenBytes: 10n,
  diskFloorBytes: 5n,
  slotsInUse: 1,
  slotCount: 6,
  conversionsRunning: 0,
  conversionsWaiting: 0,
  oldestConversionWaitSeconds: 0,
  copyQueue: [],
}

function setup() {
  const clock = { now: 0 }
  const store = createLiveStatsStore(() => clock.now)
  return { clock, store }
}

describe('live stats store', () => {
  it('keeps the latest stats for each job', () => {
    const { clock, store } = setup()
    store.recordJob(JOB, LEASE, stats(100))
    clock.now = 1_000
    store.recordJob(JOB, LEASE, stats(200))
    expect(store.jobs()).toEqual([
      {
        jobId: JOB,
        ...stats(200),
        speedHistory: { bytesPerSecond: [], newestAt: null },
      },
    ])
  })

  it('keeps one average per closed 5 seconds', () => {
    const { clock, store } = setup()
    for (const [at, speed] of [
      [0, 100],
      [1_000, 300],
      [5_000, 50],
      [10_000, 70],
    ] as const) {
      clock.now = at
      store.recordJob(JOB, LEASE, stats(speed))
    }
    expect(store.jobs()[0]!.speedHistory).toEqual({
      bytesPerSecond: [200, 50],
      newestAt: new Date(10_000),
    })
  })

  it('keeps only the last 120 points, oldest first', () => {
    const { clock, store } = setup()
    for (let i = 0; i <= 130; i++) {
      clock.now = i * 5_000
      store.recordJob(JOB, LEASE, stats(i))
    }
    const history = store.jobs()[0]!.speedHistory
    expect(history.bytesPerSecond).toHaveLength(120)
    expect(history.bytesPerSecond[0]).toBe(10)
    expect(history.bytesPerSecond[119]).toBe(129)
    expect(history.newestAt).toEqual(new Date(130 * 5_000))
  })

  it('starts the history over on a new lease token', () => {
    const { clock, store } = setup()
    store.recordJob(JOB, LEASE, stats(100))
    clock.now = 5_000
    store.recordJob(JOB, LEASE, stats(100))
    expect(store.jobs()[0]!.speedHistory.bytesPerSecond).toEqual([100])
    clock.now = 6_000
    store.recordJob(JOB, { ...LEASE, leaseToken: 'lease-2' }, stats(400))
    expect(store.jobs()[0]!.speedHistory.bytesPerSecond).toEqual([])
    expect(store.jobs()[0]!.stats).toEqual(stats(400).stats)
  })

  it('keeps conversion progress without adding to the speed history', () => {
    const { clock, store } = setup()
    store.recordJob(JOB, LEASE, stats(100))
    clock.now = 4_000
    store.recordJob(JOB, LEASE, converting(10))
    clock.now = 8_000
    store.recordJob(JOB, LEASE, converting(20))
    expect(store.jobs()).toEqual([
      {
        jobId: JOB,
        ...converting(20),
        speedHistory: { bytesPerSecond: [], newestAt: null },
      },
    ])
  })

  it('forgets a job on a clear under its lease only', () => {
    const { store } = setup()
    store.recordJob(JOB, LEASE, converting(50))
    store.clearJob(JOB, 'lease-old')
    expect(store.jobs()).toHaveLength(1)
    const before = store.version()
    store.clearJob(JOB, LEASE.leaseToken)
    expect(store.jobs()).toEqual([])
    expect(store.version()).not.toBe(before)
  })

  it('starts a job from conversion progress alone', () => {
    const { clock, store } = setup()
    store.recordJob(JOB, LEASE, converting(5))
    clock.now = 5_000
    store.recordJob(JOB, LEASE, stats(100))
    expect(store.jobs()[0]!.speedHistory.bytesPerSecond).toEqual([0])
    expect(store.jobs()[0]!.conversion).toBeNull()
  })

  it('expires a job 5 seconds after its last report', () => {
    const { clock, store } = setup()
    store.recordJob(JOB, LEASE, stats(100))
    clock.now = 5_000
    expect(store.jobs()).toHaveLength(1)
    const before = store.version()
    clock.now = 5_001
    expect(store.version()).not.toBe(before)
    expect(store.jobs()).toEqual([])
  })

  it('starts a fresh history for a job that reports again after expiring', () => {
    const { clock, store } = setup()
    store.recordJob(JOB, LEASE, stats(100))
    clock.now = 11_000
    store.recordJob(JOB, LEASE, stats(300))
    expect(store.jobs()[0]!.speedHistory.bytesPerSecond).toEqual([])
  })

  it('expires a job when its lease runs out', () => {
    const { clock, store } = setup()
    store.recordJob(
      JOB,
      { ...LEASE, leaseExpiresAt: new Date(2_000) },
      stats(100),
    )
    clock.now = 2_000
    expect(store.jobs()).toEqual([])
  })

  it('keeps the downloader status for 30 seconds', () => {
    const { clock, store } = setup()
    expect(store.downloader()).toBeNull()
    const before = store.version()
    store.recordDownloader(STATUS)
    expect(store.version()).not.toBe(before)
    clock.now = 30_000
    expect(store.downloader()).toEqual(STATUS)
    clock.now = 30_001
    expect(store.downloader()).toBeNull()
  })

  it('changes version on every report and not otherwise', () => {
    const { store } = setup()
    const first = store.version()
    expect(store.version()).toBe(first)
    store.recordJob(JOB, LEASE, stats(100))
    const second = store.version()
    expect(second).not.toBe(first)
    store.recordJob(JOB, LEASE, stats(100))
    expect(store.version()).not.toBe(second)
  })
})
