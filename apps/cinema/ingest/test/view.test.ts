import { progressPercent } from '#/ffmpeg.js'
import { readyAt } from '#/scan.js'
import type { IngestEvent } from '#/types.js'
import {
  createPlainPrinter,
  formatDuration,
  progressBar,
} from '#/view/format.js'
import {
  initialState,
  LOG_LINES,
  reduce,
  releaseStatus,
  stoppingMessage,
  type ViewState,
} from '#/view/state.js'
import { describe, expect, it } from 'vitest'

const NOW = 1_000_000
const video = '/in/Movie.2020/Movie.2020.mkv'

function run(events: IngestEvent[], now = NOW): ViewState {
  return events.reduce((s, e) => reduce(s, e, now), initialState)
}

const scan: IngestEvent = {
  type: 'scan',
  at: NOW,
  releases: [
    {
      name: 'Movie.2020',
      readyAt: NOW - 1,
      videos: [{ path: video, name: 'Movie.2020.mkv', retryAt: null }],
    },
    { name: 'Fresh', readyAt: NOW + 65_000, videos: [] },
    { name: 'Partial', readyAt: Infinity, videos: [] },
  ],
}

describe('reduce and releaseStatus', () => {
  it('shows settling countdowns, downloads, and the working video with its progress', () => {
    const state = run([
      scan,
      { type: 'step', video, step: 'converting', percent: 42 },
    ])
    const [movie, fresh, partial] = state.releases
    expect(releaseStatus(movie!, state.active, NOW)).toEqual({
      kind: 'working',
      video: {
        path: video,
        name: 'Movie.2020.mkv',
        step: 'converting',
        percent: 42,
      },
      done: 0,
      total: 1,
    })
    expect(releaseStatus(fresh!, state.active, NOW)).toEqual({
      kind: 'settling',
      readyInMs: 65_000,
    })
    expect(releaseStatus(partial!, state.active, NOW).kind).toBe('downloading')
  })

  it('keeps a failure and its retry time across the next scan', () => {
    const failed = run([
      scan,
      {
        type: 'failed',
        video,
        message: 'ffmpeg exited\nmore',
        retryAt: NOW + 3_600_000,
      },
      {
        ...scan,
        releases: [
          {
            name: 'Movie.2020',
            readyAt: NOW - 1,
            videos: [
              { path: video, name: 'Movie.2020.mkv', retryAt: NOW + 3_600_000 },
            ],
          },
        ],
      },
    ])
    expect(releaseStatus(failed.releases[0]!, null, NOW)).toEqual({
      kind: 'failed',
      retryInMs: 3_600_000,
      message: 'ffmpeg exited\nmore',
    })
    expect(failed.log.at(-1)).toMatchObject({
      level: 'error',
      text: 'Movie.2020.mkv failed: ffmpeg exited',
    })
  })

  it('drops removed releases, logs additions, and caps the log', () => {
    const state = run([
      scan,
      { type: 'ingested', video, mediaFileId: 'm1' },
      { type: 'removed', release: 'Movie.2020', hadVideos: true },
    ])
    expect(state.releases.map((r) => r.name)).toEqual(['Fresh', 'Partial'])
    expect(state.active).toBeNull()
    expect(state.log.map((l) => l.text)).toEqual(['added Movie.2020.mkv'])

    const many = run(
      Array.from({ length: LOG_LINES + 3 }, (_, i) => ({
        type: 'error' as const,
        message: `e${i}`,
      })),
    )
    expect(many.log).toHaveLength(LOG_LINES)
    expect(many.log.at(-1)?.text).toBe(`e${LOG_LINES + 2}`)
  })
})

describe('stoppingMessage', () => {
  it('says what quitting cancels at each step', () => {
    const active = (
      step: 'converting' | 'uploading' | 'finishing' | 'uploading-subtitles',
    ) => ({
      path: video,
      name: 'Movie.mkv',
      step,
      percent: null,
    })
    expect(stoppingMessage(null)).toBe('Quitting.')
    expect(stoppingMessage(active('converting'))).toContain(
      'cancelled converting Movie.mkv',
    )
    expect(stoppingMessage(active('uploading'))).toContain(
      'released its reservation',
    )
    expect(stoppingMessage(active('finishing'))).toContain(
      'after Movie.mkv is added',
    )
    expect(stoppingMessage(active('uploading-subtitles'))).toContain(
      'archiving remaining subtitles for Movie.mkv',
    )
  })
})

describe('format', () => {
  it('formats durations and bars', () => {
    expect(formatDuration(4_200)).toBe('5s')
    expect(formatDuration(125_000)).toBe('2m 05s')
    expect(formatDuration(3_780_000)).toBe('1h 03m')
    expect(progressBar(50, 10)).toBe('█████░░░░░')
    expect(progressBar(150, 4)).toBe('████')
  })

  it('prints each step once and skips progress noise in plain mode', () => {
    const lines: string[] = []
    const print = createPlainPrinter((l) => lines.push(l))
    print({ type: 'step', video, step: 'converting', percent: 1 })
    print({ type: 'step', video, step: 'converting', percent: 50 })
    print({ type: 'step', video, step: 'uploading', percent: 10 })
    print({ type: 'ingested', video, mediaFileId: 'm1' })
    expect(lines).toEqual([
      'converting Movie.2020.mkv',
      'uploading Movie.2020.mkv',
      `ingested ${video} as media file m1`,
    ])
  })
})

describe('progressPercent', () => {
  it('reads out_time_us against the duration and treats progress=end as done', () => {
    expect(progressPercent('out_time_us=1500000', 3)).toBe(50)
    expect(progressPercent('out_time_us=9000000', 3)).toBe(100)
    expect(progressPercent('out_time_us=1500000', null)).toBeNull()
    expect(progressPercent('progress=end', null)).toBe(100)
    expect(progressPercent('bitrate=1k', 3)).toBeNull()
  })
})

describe('readyAt', () => {
  it('waits on the newest file and never readies a partial download', () => {
    const files = [
      { path: '/in/a/x.mkv', mtimeMs: 100 },
      { path: '/in/a/y.srt', mtimeMs: 300 },
    ]
    expect(readyAt({ paths: [], files, videos: [] }, 50)).toBe(350)
    expect(
      readyAt(
        {
          paths: [],
          files: [...files, { path: '/in/a/z.mkv.part', mtimeMs: 0 }],
          videos: [],
        },
        50,
      ),
    ).toBe(Infinity)
  })
})
