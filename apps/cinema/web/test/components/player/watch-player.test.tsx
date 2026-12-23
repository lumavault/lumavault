import { Code, ConnectError } from '@connectrpc/connect'
import {
  NoPlayableSourceErrorSchema,
  NoPlayableSourceReason,
  type ReportProgressRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import {
  FILE_CHECK_INTERVAL_MS,
  QUALITY_NOTICE_MS,
} from '#/components/player/constants'
import {
  findNativeVideo,
  findVideo,
  playbackResponse,
  renderPlayer,
} from '#test/support/render-player'
import {
  failVideo,
  loadVideo,
  playTo,
  setPlaying,
  stubMediaPlayback,
} from '#test/support/video'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

function reported(reports: ReportProgressRequest[]) {
  return reports.map((r) => ({
    target: r.target?.target,
    positionMs: r.positionMs,
    durationMs: r.durationMs,
  }))
}

let play: ReturnType<typeof stubMediaPlayback>['play']

beforeEach(() => {
  play = stubMediaPlayback().play
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WatchPlayer', () => {
  it('asks for movie sources with what the browser can play', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) =>
        type === 'application/vnd.apple.mpegurl'
          ? 'maybe'
          : type.includes('avc1') || type.includes('mp4a')
            ? 'probably'
            : '',
    )
    const { getPlayback } = renderPlayer(() => playbackResponse())

    const video = await findNativeVideo()
    expect(video).toHaveAttribute(
      'src',
      'http://localhost:8080/v1/objects/o1/stream?token=a',
    )
    const req = getPlayback.mock.calls[0]![0]
    expect(req.target?.target).toEqual({ case: 'movieId', value: 'm1' })
    expect(req.capabilities?.videoCodecs).toEqual(['h264'])
    expect(req.capabilities?.audioCodecs).toEqual(['aac'])
    expect(req.capabilities?.containers).toEqual(['hls'])
  })

  it('takes the whole screen with no top bar', async () => {
    renderPlayer(() => playbackResponse())

    await findNativeVideo()
    expect(screen.getByRole('heading', { name: 'Player' })).toBeInTheDocument()
    expect(screen.queryByRole('banner')).toBeNull()
  })

  it('plays episodes by episode ID', async () => {
    const { getPlayback, reports, router } = renderPlayer(
      () => playbackResponse(),
      '/watch/episode/e7',
    )

    const video = await findNativeVideo()
    expect(getPlayback.mock.calls[0]![0].target?.target).toEqual({
      case: 'episodeId',
      value: 'e7',
    })
    loadVideo(video)
    playTo(video, 12)
    await router.navigate({ to: '/' })
    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.target?.target).toEqual({
      case: 'episodeId',
      value: 'e7',
    })
  })

  it('starts at the resume position and plays', async () => {
    renderPlayer(() => playbackResponse({ resumeMs: 754_000n }))

    const video = await findNativeVideo()
    loadVideo(video)
    expect(video.currentTime).toBe(754)
    expect(play).toHaveBeenCalled()
  })

  it('reports progress every 10 seconds while playing, and on pause', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { reports } = renderPlayer(() => playbackResponse())

    const video = await vi.waitFor(findNativeVideo)
    loadVideo(video)
    fireEvent.play(video)
    playTo(video, 9.5)
    vi.advanceTimersByTime(10_000)
    await vi.waitFor(() => expect(reports).toHaveLength(1))

    playTo(video, 15)
    fireEvent.pause(video)
    await vi.waitFor(() => expect(reports).toHaveLength(2))

    // Paused videos stay quiet.
    vi.advanceTimersByTime(30_000)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reported(reports)).toEqual([
      {
        target: { case: 'movieId', value: 'm1' },
        positionMs: 9500n,
        durationMs: 7_200_000n,
      },
      {
        target: { case: 'movieId', value: 'm1' },
        positionMs: 15_000n,
        durationMs: 7_200_000n,
      },
    ])
  })

  it('reports progress when leaving the player', async () => {
    const { reports, router } = renderPlayer(() => playbackResponse())

    const video = await findNativeVideo()
    loadVideo(video)
    playTo(video, 100)
    await router.navigate({ to: '/' })

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(100_000n)
  })

  it('reports progress when the page is closed', async () => {
    const { reports } = renderPlayer(() => playbackResponse())

    const video = await findNativeVideo()
    loadVideo(video)
    playTo(video, 42)
    fireEvent(window, new Event('pagehide'))

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(42_000n)
  })

  it('never overwrites saved progress before the resume position applies', async () => {
    const { reports, router } = renderPlayer(() =>
      playbackResponse({ resumeMs: 600_000n }),
    )

    await findNativeVideo()
    await router.navigate({ to: '/' })

    await screen.findByRole('navigation', { name: 'Main' })
    expect(reports).toHaveLength(0)
  })

  it('asks for a new link and carries on when the link expires', async () => {
    let calls = 0
    const { getPlayback } = renderPlayer(() => {
      calls += 1
      return calls === 1
        ? playbackResponse({ url: 'http://gw/stale', expiresInMs: -1000 })
        : playbackResponse({ url: 'http://gw/fresh', resumeMs: 1_000n })
    })

    const stale = await findNativeVideo()
    loadVideo(stale)
    fireEvent.play(stale)
    playTo(stale, 3600)
    play.mockClear()
    failVideo(stale, 2)

    await waitFor(() => expect(getPlayback).toHaveBeenCalledTimes(2))
    const fresh = await waitFor(() => {
      const video = screen.getByRole('main').querySelector('video')
      expect(video).toHaveAttribute('src', 'http://gw/fresh')
      return video!
    })
    loadVideo(fresh)
    expect(fresh.currentTime).toBe(3600)
    expect(play).toHaveBeenCalled()
  })

  it('stays paused at the same spot when the link expired while paused', async () => {
    let calls = 0
    renderPlayer(() => {
      calls += 1
      return calls === 1
        ? playbackResponse({ url: 'http://gw/stale', expiresInMs: -1000 })
        : playbackResponse({ url: 'http://gw/fresh' })
    })

    const stale = await findNativeVideo()
    loadVideo(stale)
    playTo(stale, 120)
    fireEvent.pause(stale)
    play.mockClear()
    failVideo(stale, 4)

    const fresh = await waitFor(() => {
      const video = screen.getByRole('main').querySelector('video')
      expect(video).toHaveAttribute('src', 'http://gw/fresh')
      return video!
    })
    loadVideo(fresh)
    expect(fresh.currentTime).toBe(120)
    expect(play).not.toHaveBeenCalled()
  })

  it.each([
    [
      NoPlayableSourceReason.UNSPECIFIED,
      "This title isn't available to play yet.",
    ],
    [NoPlayableSourceReason.NO_FILE, "This title isn't available to play yet."],
    [
      NoPlayableSourceReason.NOT_CONVERTED,
      'This title is still being prepared.',
    ],
    [
      NoPlayableSourceReason.NO_AUDIO,
      "This copy has no sound and can't be played.",
    ],
    [
      NoPlayableSourceReason.APPLE_DEVICES_ONLY,
      'This title plays only in the Cinema app on Apple devices.',
    ],
  ])(
    'explains why the server has no source (reason %s)',
    async (reason, message) => {
      renderPlayer(() => {
        throw new ConnectError(
          'no source',
          Code.FailedPrecondition,
          undefined,
          [
            {
              desc: NoPlayableSourceErrorSchema,
              value: {
                target: { target: { case: 'movieId', value: 'm1' } },
                reason,
              },
            },
          ],
        )
      })

      expect(
        await screen.findByRole('heading', { name: message }),
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    },
  )

  it.each([
    [
      'rejects the stream',
      () => {},
      (video: HTMLVideoElement) => failVideo(video, 4),
    ],
    [
      'plays no HLS at all',
      () =>
        vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue(''),
      () => {},
    ],
  ])('explains when the browser %s', async (_, setUp, fail) => {
    setUp()
    renderPlayer(() => playbackResponse())

    fail(await findVideo())

    expect(
      await screen.findByRole('heading', {
        name: "Your browser can't play this file.",
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('Try Safari.')).toBeInTheDocument()
  })

  it('offers a retry when playback fails for another reason', async () => {
    const { getPlayback } = renderPlayer(() => playbackResponse())

    failVideo(await findNativeVideo(), 2)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(getPlayback).toHaveBeenCalledTimes(2))
    expect(await findNativeVideo()).toBeInTheDocument()
  })

  it('goes home from Back when the player was opened directly', async () => {
    renderPlayer(() => playbackResponse())

    await findNativeVideo()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(
      await screen.findByRole('navigation', { name: 'Main' }),
    ).toBeInTheDocument()
  })

  it('sends no Play now viewing reports for library playback', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const { unmount } = renderPlayer(() => playbackResponse())

    const video = await findNativeVideo()
    loadVideo(video)
    fireEvent.loadedData(video)
    setPlaying(video, true)
    fireEvent.playing(video)
    playTo(video, 30)
    fireEvent.waiting(video)
    fireEvent.playing(video)
    unmount()

    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('quality upgrades', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    })
  })

  async function nextCheck() {
    await act(() => vi.advanceTimersByTimeAsync(FILE_CHECK_INTERVAL_MS))
  }

  it('moves to a better copy at the same position and says so', async () => {
    let fileId = 'f1'
    const { getPlayback } = renderPlayer(
      () =>
        fileId === 'f1'
          ? playbackResponse({ url: 'http://gw/low', mediaFileId: 'f1' })
          : playbackResponse({ url: 'http://gw/high', mediaFileId: 'f2' }),
      '/watch/movie/m1',
      () => fileId,
    )

    const low = await findNativeVideo()
    loadVideo(low)
    setPlaying(low, true)
    playTo(low, 1800)

    await nextCheck()
    expect(getPlayback).toHaveBeenCalledTimes(1)
    expect(low).toHaveAttribute('src', 'http://gw/low')

    fileId = 'f2'
    await nextCheck()
    const high = await waitFor(() => {
      const video = screen.getByRole('main').querySelector('video')
      expect(video).toHaveAttribute('src', 'http://gw/high')
      return video!
    })
    loadVideo(high)
    expect(high.currentTime).toBe(1800)
    expect(screen.getByRole('status')).toHaveTextContent('Quality upgraded')

    await act(() => vi.advanceTimersByTimeAsync(QUALITY_NOTICE_MS))
    expect(screen.queryByText('Quality upgraded')).toBeNull()
  })

  it('does not check while paused', async () => {
    const files = vi.fn(() => 'f2')
    renderPlayer(
      () => playbackResponse({ mediaFileId: 'f1' }),
      '/watch/movie/m1',
      files,
    )

    const video = await findNativeVideo()
    loadVideo(video)
    fireEvent.pause(video)
    await nextCheck()

    expect(files).not.toHaveBeenCalled()
  })
})
