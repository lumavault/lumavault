import { create } from '@bufbuild/protobuf'
import {
  EpisodeSchema,
  type GetPlaybackRequest,
  type ReportProgressRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { cinemaConfig } from '#/config'
import {
  isForTv,
  openPlayerWithCast,
  TV_4K,
  TV_LINK,
} from '#test/support/cast-player'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
import { fakeCastSender } from '#test/support/fake-cast-sender'
import { playbackResponse } from '#test/support/render-player'
import { loadVideo, playTo, stubMediaPlayback } from '#test/support/video'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

const dune = makeMovie({ id: 'm1', title: 'Dune' })
const andor = makeSeries({ id: 's1', title: 'Andor' })

function moviePlayback(req: GetPlaybackRequest) {
  return playbackResponse({
    movie: dune,
    url: isForTv(req) ? TV_LINK : undefined,
  })
}

// Episode two of three, and episode three once the viewer is on it.
function episodePlayback(req: GetPlaybackRequest) {
  const onThree = req.target?.target.value === 'e3'
  return playbackResponse({
    series: andor,
    episode: create(EpisodeSchema, {
      id: onThree ? 'e3' : 'e2',
      title: onThree ? 'Three' : 'Two',
    }),
    nextEpisode: onThree
      ? undefined
      : create(EpisodeSchema, { id: 'e3', title: 'Three' }),
    url: isForTv(req) ? TV_LINK : undefined,
  })
}

// The page keeps one Cast connection for its whole life, so the tests share one stand-in for
// Google's library and each leaves it with no TV connected.
const sender = fakeCastSender()

// Opens a title, plays to a position and moves it to a TV.
async function cast(
  seconds: number,
  getPlayback: (req: GetPlaybackRequest) => unknown = moviePlayback,
  path = '/watch/movie/m1',
) {
  const opened = await openPlayerWithCast(sender, getPlayback, path)
  loadVideo(opened.video)
  playTo(opened.video, seconds)
  const tv = sender.pickTv('Living Room TV')
  tv.receive({ type: 'abilities', abilities: TV_4K })
  await screen.findByText('Playing on Living Room TV')
  return { ...opened, tv }
}

function castEpisodeTwo() {
  return cast(60, episodePlayback, '/watch/episode/e2')
}

function saved(reports: ReportProgressRequest[]) {
  return reports.map((report) => ({
    target: report.target?.target,
    positionMs: report.positionMs,
    durationMs: report.durationMs,
  }))
}

beforeAll(() => {
  cinemaConfig.castAppId = 'CAFE1234'
  sender.install()
})

afterAll(() => {
  cinemaConfig.castAppId = ''
  sender.uninstall()
})

beforeEach(() => {
  stubMediaPlayback()
})

afterEach(() => {
  sender.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the panel as the TV remote', () => {
  it('pauses and plays the TV', async () => {
    await cast(754)

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(sender.tvPaused()).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    expect(sender.tvPaused()).toBe(false)
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
  })

  it('skips 10 seconds either way from where the TV is', async () => {
    await cast(754)
    act(() => sender.tvAt(900))

    fireEvent.click(screen.getByRole('button', { name: 'Forward 10 seconds' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back 10 seconds' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back 10 seconds' }))

    expect(sender.seeks).toEqual([910, 900, 890])
  })

  it("shows the TV's position on the seek bar and the time left", async () => {
    await cast(754)

    act(() => sender.tvAt(1800))

    const seek = screen.getByRole('slider', { name: 'Seek' })
    expect(seek).toHaveAttribute('aria-valuenow', '1800')
    expect(seek).toHaveAttribute('aria-valuetext', '30:00 of 2:00:00')
    expect(screen.getByText('1:30:00')).toBeInTheDocument()
  })

  it('seeks the TV from the seek bar', async () => {
    await cast(754)
    const seek = screen.getByRole('slider', { name: 'Seek' })
    vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
    } as DOMRect)

    fireEvent.pointerDown(seek, { clientX: 500 })
    fireEvent.pointerUp(seek, { clientX: 500 })

    expect(sender.seeks).toEqual([3600])
    // The bar moves at once, before the TV reports the new position.
    expect(seek).toHaveAttribute('aria-valuenow', '3600')
  })

  it("changes the TV's volume and mutes it", async () => {
    await cast(754)

    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), {
      target: { value: '0.4' },
    })
    expect(sender.volumes).toEqual([0.4])

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    expect(sender.tvMuted()).toBe(true)
    expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument()
  })

  it('has no volume control for a TV whose volume only its own remote changes', async () => {
    await cast(754)

    act(() => sender.tvVolume(1, { fixed: true }))

    expect(screen.queryByRole('slider', { name: 'Volume' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull()
  })

  it('answers the keyboard shortcuts on the TV', async () => {
    await cast(754)
    act(() => sender.tvAt(900))

    fireEvent.keyDown(window, { key: ' ' })
    expect(sender.tvPaused()).toBe(true)
    fireEvent.keyDown(window, { key: 'k' })
    expect(sender.tvPaused()).toBe(false)
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(sender.seeks).toEqual([910, 900])
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(sender.volumes.at(-1)).toBeCloseTo(0.9)
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(sender.volumes.at(-1)).toBeCloseTo(1)
    fireEvent.keyDown(window, { key: 'm' })
    expect(sender.tvMuted()).toBe(true)
  })

  it("follows what someone does with the TV's own remote", async () => {
    await cast(754)

    act(() => sender.tvAt(800, true))
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()

    act(() => sender.tvVolume(0.2))
    expect(screen.getByRole('slider', { name: 'Volume' })).toHaveValue('0.2')
  })
})

describe('watch progress while casting', () => {
  it("saves the TV's position every 10 seconds while it plays, and on pause", async () => {
    const { reports, video } = await openPlayerWithCast(sender, moviePlayback)
    loadVideo(video)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await vi.waitFor(() =>
      expect(screen.getByText('Playing on Living Room TV')).toBeInTheDocument(),
    )

    act(() => sender.tvAt(760))
    act(() => vi.advanceTimersByTime(10_000))
    await vi.waitFor(() => expect(reports).toHaveLength(1))

    act(() => sender.tvAt(775, true))
    await vi.waitFor(() => expect(reports).toHaveLength(2))

    // A paused TV stays quiet.
    act(() => vi.advanceTimersByTime(30_000))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(saved(reports)).toEqual([
      {
        target: { case: 'movieId', value: 'm1' },
        positionMs: 760_000n,
        durationMs: 7_200_000n,
      },
      {
        target: { case: 'movieId', value: 'm1' },
        positionMs: 775_000n,
        durationMs: 7_200_000n,
      },
    ])
  })

  it("saves the TV's position once when the cast stops", async () => {
    const { reports } = await cast(754)
    act(() => sender.tvAt(1300))

    act(() => sender.stop())

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(1_300_000n)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(reports).toHaveLength(1)
  })

  it("saves the TV's position when the viewer leaves the player", async () => {
    const { reports, router } = await cast(754)
    act(() => sender.tvAt(1300))

    await router.navigate({ to: '/' })

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(1_300_000n)
  })

  it("saves the TV's position when the page is closed", async () => {
    const { reports } = await cast(754)
    act(() => sender.tvAt(1300))

    fireEvent(window, new Event('pagehide'))

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(1_300_000n)
  })

  it('saves nothing while the TV names the start of the title', async () => {
    const { reports } = await cast(754)

    // A TV that has not yet moved to where the viewer was.
    act(() => sender.tvAt(0))
    act(() => sender.stop())
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(reports.map((report) => report.positionMs)).toEqual([754_000n])
  })

  it('saves the title as watched to the end when it ends on the TV', async () => {
    const { reports } = await cast(754)
    act(() => sender.tvAt(7190))

    act(() => sender.tvUnloads())

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(saved(reports)[0]).toEqual({
      target: { case: 'movieId', value: 'm1' },
      positionMs: 7_200_000n,
      durationMs: 7_200_000n,
    })
  })
})

describe('the end of a title on the TV', () => {
  it('starts the next episode on the TV when an episode ends', async () => {
    const { tv, router } = await castEpisodeTwo()

    act(() => sender.tvUnloads())

    await waitFor(() => expect(tv.loads).toHaveLength(2))
    expect(router.state.location.pathname).toBe('/watch/episode/e3')
    expect(tv.loads[1]!.media).toMatchObject({
      customData: { key: 'episodeId:e3' },
      metadata: { title: 'Andor' },
    })
    expect(
      await screen.findByText('Playing on Living Room TV'),
    ).toBeInTheDocument()
  })

  it('starts the next episode on the TV from the Next episode button', async () => {
    const { tv, router } = await castEpisodeTwo()

    fireEvent.click(screen.getByRole('button', { name: 'Next episode' }))

    await waitFor(() => expect(tv.loads).toHaveLength(2))
    expect(router.state.location.pathname).toBe('/watch/episode/e3')
    expect(tv.loads[1]!.media.customData).toMatchObject({
      key: 'episodeId:e3',
    })
  })

  it('stays on the episode when the cast is stopped before the end', async () => {
    const { router } = await castEpisodeTwo()

    act(() => sender.stop())
    await waitFor(() => expect(screen.queryByText(/Playing on/)).toBeNull())

    expect(router.state.location.pathname).toBe('/watch/episode/e2')
  })

  it('says a movie finished and switches off play, skip and seek', async () => {
    const { tv, router } = await cast(754)
    act(() => sender.tvAt(7190))

    act(() => sender.tvUnloads())

    expect(screen.getByRole('status')).toHaveTextContent(
      'Finished on Living Room TV',
    )
    expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Forward 10 seconds' }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Back 10 seconds' }),
    ).toBeDisabled()
    expect(screen.getByRole('slider', { name: 'Seek' })).toHaveAttribute(
      'aria-valuenow',
      '7200',
    )
    expect(screen.queryByRole('button', { name: 'Next episode' })).toBeNull()
    expect(router.state.location.pathname).toBe('/watch/movie/m1')
    expect(tv.loads).toHaveLength(1)
  })
})
