import { create } from '@bufbuild/protobuf'
import {
  EpisodeSchema,
  QualityTier,
  type GetPlaybackRequest,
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
import { findNativeVideo, playbackResponse } from '#test/support/render-player'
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

// The link in the reply the page asked for itself, and in each reply it asked for on the TV's
// behalf. The server signs a new one into every reply.
const PAGE_PROGRESS = 'http://localhost:4000/api/cinema/progress/movie/m1?sig=p'
function tvProgress(nth: number) {
  return `http://localhost:4000/api/cinema/progress/movie/m1?sig=tv${nth}`
}

let tvReplies = 0

function moviePlayback(req: GetPlaybackRequest) {
  const forTv = isForTv(req)
  if (forTv) tvReplies += 1
  return playbackResponse({
    movie: dune,
    url: forTv ? TV_LINK : undefined,
    qualityTiers: [
      QualityTier.QUALITY_TIER_1080P,
      QualityTier.QUALITY_TIER_720P,
    ],
    progressUrl: forTv ? tvProgress(tvReplies) : PAGE_PROGRESS,
  })
}

// Episode two of three, and episode three once the viewer is on it.
function episodePlayback(req: GetPlaybackRequest) {
  const id = req.target?.target.value === 'e3' ? 'e3' : 'e2'
  return playbackResponse({
    series: andor,
    episode: create(EpisodeSchema, { id, title: id }),
    nextEpisode:
      id === 'e2'
        ? create(EpisodeSchema, { id: 'e3', title: 'e3' })
        : undefined,
    url: isForTv(req) ? TV_LINK : undefined,
    progressUrl: `http://localhost:4000/api/cinema/progress/episode/${id}?sig=${isForTv(req) ? 'tv' : 'p'}`,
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

// The progress links the page handed the receiver, oldest first.
function linksGiven(tv: { sent: unknown[] }) {
  return tv.sent.filter(
    (message) => (message as { type: string }).type === 'setProgressLink',
  )
}

const RECEIVER_SAVES = { type: 'progress', key: 'movieId:m1', saving: true }
const RECEIVER_STOPPED = { type: 'progress', key: 'movieId:m1', saving: false }

// Long enough for a report on its way to the server to arrive.
async function settled() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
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
  tvReplies = 0
  stubMediaPlayback()
})

afterEach(() => {
  sender.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('handing the receiver the progress link', () => {
  it("sends the link from the server's reply for the TV once the TV has the title", async () => {
    const { tv } = await cast(754)

    await waitFor(() =>
      expect(linksGiven(tv)).toEqual([
        { type: 'setProgressLink', key: 'movieId:m1', url: tvProgress(1) },
      ]),
    )
  })

  it('keeps the link out of the load, which every connected page can read', async () => {
    const { tv } = await cast(754)

    expect(JSON.stringify(tv.loads)).not.toContain('progress')
  })

  it('sends no link for a load the TV refuses', async () => {
    const { video } = await openPlayerWithCast(sender, moviePlayback)
    loadVideo(video)
    const tv = sender.pickTv('Living Room TV')
    tv.refuseLoads()
    tv.receive({ type: 'abilities', abilities: TV_4K })

    await screen.findByText(/^Living Room TV can't play this title/)
    expect(linksGiven(tv)).toEqual([])
  })

  it('sends the new link when a quality change loads the title again', async () => {
    const { tv } = await cast(754)
    await waitFor(() => expect(linksGiven(tv)).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'Quality' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '720p' }))

    await waitFor(() =>
      expect(linksGiven(tv)).toEqual([
        { type: 'setProgressLink', key: 'movieId:m1', url: tvProgress(1) },
        { type: 'setProgressLink', key: 'movieId:m1', url: tvProgress(2) },
      ]),
    )
  })

  it("sends the next episode's link under the next episode's name", async () => {
    const { tv, router } = await cast(60, episodePlayback, '/watch/episode/e2')
    await waitFor(() => expect(linksGiven(tv)).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'Next episode' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/watch/episode/e3'),
    )

    await waitFor(() =>
      expect(linksGiven(tv)).toEqual([
        {
          type: 'setProgressLink',
          key: 'episodeId:e2',
          url: 'http://localhost:4000/api/cinema/progress/episode/e2?sig=tv',
        },
        {
          type: 'setProgressLink',
          key: 'episodeId:e3',
          url: 'http://localhost:4000/api/cinema/progress/episode/e3?sig=tv',
        },
      ]),
    )
  })

  it('gives its own link when it joins a cast again after a reload', async () => {
    await openPlayerWithCast(sender, moviePlayback)

    const tv = sender.rejoin('Living Room TV', {
      key: 'movieId:m1',
      seconds: 500,
    })
    await screen.findByText('Playing on Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })
    act(() => sender.tvAt(520))
    await settled()

    // The page asked the server for nothing on the TV's behalf, so the link is its own.
    expect(tvReplies).toBe(0)
    expect(linksGiven(tv)).toEqual([
      { type: 'setProgressLink', key: 'movieId:m1', url: PAGE_PROGRESS },
    ])
  })

  it('gives no link of its own once that link has run out', async () => {
    await openPlayerWithCast(sender, moviePlayback)

    // The tab sat open past the six hours its links last, and another tab then starts a cast.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 7 * 60 * 60 * 1000)
    const tv = sender.rejoin('Living Room TV', {
      key: 'movieId:m1',
      seconds: 500,
    })
    await screen.findByText('Playing on Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await settled()

    expect(linksGiven(tv)).toEqual([])
  })

  it('gives no link while the TV plays another title', async () => {
    await openPlayerWithCast(sender, moviePlayback)

    const tv = sender.rejoin('Living Room TV', {
      key: 'movieId:other',
      seconds: 500,
    })
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await settled()

    expect(linksGiven(tv)).toEqual([])
  })
})

describe('who saves watch progress during a cast', () => {
  // Casts with the 10 second timer under the test's control.
  async function castOnFakeClock() {
    const opened = await openPlayerWithCast(sender, moviePlayback)
    loadVideo(opened.video)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await vi.waitFor(() =>
      expect(screen.getByText('Playing on Living Room TV')).toBeInTheDocument(),
    )
    return { ...opened, tv }
  }

  it('is the browser until the receiver says it saves', async () => {
    const { reports } = await castOnFakeClock()

    act(() => sender.tvAt(760))
    act(() => vi.advanceTimersByTime(10_000))

    await vi.waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(760_000n)
  })

  it('is the receiver alone once it says it saves', async () => {
    const { reports, tv } = await castOnFakeClock()
    act(() => tv.receive(RECEIVER_SAVES))

    act(() => sender.tvAt(760))
    act(() => vi.advanceTimersByTime(10_000))
    act(() => sender.tvAt(775, true))
    act(() => vi.advanceTimersByTime(30_000))
    act(() => sender.tvUnloads())
    await settled()

    expect(reports).toEqual([])
  })

  it('is the browser again when the receiver stops saving', async () => {
    const { reports, tv } = await castOnFakeClock()
    act(() => tv.receive(RECEIVER_SAVES))
    act(() => sender.tvAt(760))
    act(() => vi.advanceTimersByTime(10_000))

    act(() => tv.receive(RECEIVER_STOPPED))
    act(() => sender.tvAt(770))
    act(() => vi.advanceTimersByTime(10_000))

    await vi.waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(770_000n)
  })

  it("stays the browser when the receiver saves another title's progress", async () => {
    const { reports, tv } = await castOnFakeClock()
    act(() =>
      tv.receive({ type: 'progress', key: 'movieId:other', saving: true }),
    )

    act(() => sender.tvAt(760))
    act(() => vi.advanceTimersByTime(10_000))

    await vi.waitFor(() => expect(reports).toHaveLength(1))
  })

  it("saves the TV's last position from the browser when the cast stops", async () => {
    const { reports, tv } = await cast(754)
    act(() => tv.receive(RECEIVER_SAVES))
    act(() => sender.tvAt(1300))

    act(() => sender.stop())

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(1_300_000n)
  })

  it('saves no old position when the page slept through the end of the cast', async () => {
    const { reports, tv } = await cast(754)
    act(() => tv.receive(RECEIVER_SAVES))
    act(() => sender.tvAt(1300))
    // The same spy the player's start-up already called.
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play')
    play.mockClear()

    // The lid closes, the TV plays on and saves, and the cast is over when the lid opens.
    const wake = Date.now() + 3 * 60 * 60 * 1000
    vi.spyOn(Date, 'now').mockReturnValue(wake)
    act(() => sender.stop())
    await waitFor(() => expect(screen.queryByText(/Playing on/)).toBeNull())
    const video = await findNativeVideo()
    loadVideo(video)
    await settled()

    // The browser shows where the TV was hours ago, paused, and leaving the page saves none of it.
    expect(video.currentTime).toBe(1300)
    expect(play).not.toHaveBeenCalled()
    fireEvent(window, new Event('pagehide'))
    await settled()
    expect(reports).toEqual([])

    // Playing on from there is the viewer's own choice, and is saved as before.
    fireEvent.play(video)
    fireEvent(window, new Event('pagehide'))
    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(1_300_000n)
  })

  it('saves the last position after a short gap when the browser was the one saving', async () => {
    const { reports } = await cast(754)
    act(() => sender.tvAt(1300))

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 1000)
    act(() => sender.stop())

    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(1_300_000n)
  })

  it('saves nothing from the browser when the viewer leaves the player and the TV plays on', async () => {
    const { reports, router, tv } = await cast(754)
    act(() => tv.receive(RECEIVER_SAVES))
    act(() => sender.tvAt(1300))

    await router.navigate({ to: '/' })
    fireEvent(window, new Event('pagehide'))
    await settled()

    expect(reports).toEqual([])
  })

  it('saves nothing from the browser when the page closes and the TV plays on', async () => {
    const { reports, tv } = await cast(754)
    act(() => tv.receive(RECEIVER_SAVES))
    act(() => sender.tvAt(1300))

    fireEvent(window, new Event('pagehide'))
    await settled()

    expect(reports).toEqual([])
  })
})
