import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  GetPlaybackResponseSchema,
  NoPlayableSourceErrorSchema,
  ReportProgressResponseSchema,
  type GetPlaybackRequest,
  type ReportProgressRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderCinema } from '#test/support/render-cinema'
import {
  failVideo,
  loadVideo,
  playTo,
  stubMediaPlayback,
} from '#test/support/video'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

const HOUR_MS = 60 * 60 * 1000

function playbackResponse(
  options: { url?: string; expiresInMs?: number; resumeMs?: bigint } = {},
) {
  return create(GetPlaybackResponseSchema, {
    sources: [
      {
        url:
          options.url ?? 'http://localhost:8080/v1/objects/o1/stream?token=a',
        mimeType: 'video/mp4',
        expiresAt: timestampFromDate(
          new Date(Date.now() + (options.expiresInMs ?? 6 * HOUR_MS)),
        ),
      },
    ],
    resumePositionMs: options.resumeMs ?? 0n,
  })
}

function renderPlayer(
  getPlayback: (req: GetPlaybackRequest) => unknown,
  initialPath = '/watch/movie/m1',
) {
  const reports: ReportProgressRequest[] = []
  const getPlaybackSpy = vi.fn(getPlayback)
  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      getPlayback: getPlaybackSpy as never,
      reportProgress: (req) => {
        reports.push(req)
        return create(ReportProgressResponseSchema, {})
      },
    },
  })
  return { ...rendered, reports, getPlayback: getPlaybackSpy }
}

async function findVideo() {
  const main = await screen.findByRole('main')
  await waitFor(() => expect(main.querySelector('video')).not.toBeNull())
  return main.querySelector('video')!
}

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
  vi.restoreAllMocks()
})

describe('WatchPlayer', () => {
  it('asks for movie sources with what the browser can play', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) =>
        type === 'video/mp4' || type.includes('avc1') || type.includes('mp4a')
          ? 'probably'
          : '',
    )
    const { getPlayback } = renderPlayer(() => playbackResponse())

    const video = await findVideo()
    expect(video).toHaveAttribute(
      'src',
      'http://localhost:8080/v1/objects/o1/stream?token=a',
    )
    const req = getPlayback.mock.calls[0]![0]
    expect(req.target?.target).toEqual({ case: 'movieId', value: 'm1' })
    expect(req.capabilities?.videoCodecs).toEqual(['h264'])
    expect(req.capabilities?.audioCodecs).toEqual(['aac'])
    expect(req.capabilities?.containers).toEqual(['mp4'])
  })

  it('takes the whole screen with no top bar', async () => {
    renderPlayer(() => playbackResponse())

    await findVideo()
    expect(screen.getByRole('heading', { name: 'Player' })).toBeInTheDocument()
    expect(screen.queryByRole('banner')).toBeNull()
  })

  it('plays episodes by episode ID', async () => {
    const { getPlayback, reports, router } = renderPlayer(
      () => playbackResponse(),
      '/watch/episode/e7',
    )

    const video = await findVideo()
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

    const video = await findVideo()
    loadVideo(video)
    expect(video.currentTime).toBe(754)
    expect(play).toHaveBeenCalled()
  })

  it('reports progress every 10 seconds while playing, and on pause', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { reports } = renderPlayer(() => playbackResponse())

    const video = await vi.waitFor(findVideo)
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

    const video = await findVideo()
    loadVideo(video)
    playTo(video, 100)
    await router.navigate({ to: '/' })

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(100_000n)
  })

  it('reports progress when the page is closed', async () => {
    const { reports } = renderPlayer(() => playbackResponse())

    const video = await findVideo()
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

    await findVideo()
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

    const stale = await findVideo()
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

    const stale = await findVideo()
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

  it('explains when the server has no source', async () => {
    renderPlayer(() => {
      throw new ConnectError('no source', Code.FailedPrecondition, undefined, [
        {
          desc: NoPlayableSourceErrorSchema,
          value: { target: { target: { case: 'movieId', value: 'm1' } } },
        },
      ])
    })

    expect(
      await screen.findByRole('heading', {
        name: "This title isn't available to play yet.",
      }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it.each([
    [
      'loads without a picture',
      (video: HTMLVideoElement) => loadVideo(video, { videoWidth: 0 }),
    ],
    ['rejects the file', (video: HTMLVideoElement) => failVideo(video, 4)],
  ])('explains when the browser %s', async (_, fail) => {
    renderPlayer(() => playbackResponse())

    fail(await findVideo())

    expect(
      await screen.findByRole('heading', {
        name: "Your browser can't play this file.",
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Try Safari, or download it from the title page.'),
    ).toBeInTheDocument()
  })

  it('offers a retry when playback fails for another reason', async () => {
    const { getPlayback } = renderPlayer(() => playbackResponse())

    failVideo(await findVideo(), 2)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(getPlayback).toHaveBeenCalledTimes(2))
    expect(await findVideo()).toBeInTheDocument()
  })

  it('goes home from Back when the player was opened directly', async () => {
    renderPlayer(() => playbackResponse())

    await findVideo()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(
      await screen.findByRole('navigation', { name: 'Main' }),
    ).toBeInTheDocument()
  })
})
