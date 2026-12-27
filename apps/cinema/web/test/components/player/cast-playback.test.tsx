import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  EpisodeSchema,
  NoPlayableSourceErrorSchema,
  NoPlayableSourceReason,
  QualityTier,
  type GetPlaybackRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { act, screen, waitFor } from '@testing-library/react'
import { QUALITY_CAP_STORAGE_KEY } from '#/components/player/constants'
import { cinemaConfig } from '#/config'
import {
  isForTv,
  openPlayerWithCast,
  TV_4K,
  TV_LINK,
} from '#test/support/cast-player'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
import { fakeCastSender } from '#test/support/fake-cast-sender'
import {
  findNativeVideo,
  playbackResponse,
  renderPlayer,
} from '#test/support/render-player'
import {
  loadVideo,
  playTo,
  setPlaying,
  stubMediaPlayback,
} from '#test/support/video'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

const dune = makeMovie({ id: 'm1', title: 'Dune' })

function moviePlayback(req: GetPlaybackRequest) {
  return playbackResponse({
    movie: dune,
    url: isForTv(req) ? TV_LINK : undefined,
  })
}

// A server that takes a moment over a TV's request, as a real one does, so the page is seen
// holding the browser's video meanwhile.
async function afterAMoment() {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

// A server that holds a TV's request until the test lets it go, so the test can move first.
function heldForTv(answer: (req: GetPlaybackRequest) => unknown) {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  return {
    release,
    getPlayback: async (req: GetPlaybackRequest) => {
      if (isForTv(req)) await held
      return answer(req)
    },
  }
}

function noVersionForTv(req: GetPlaybackRequest) {
  if (!isForTv(req)) return moviePlayback(req)
  throw new ConnectError('no source', Code.FailedPrecondition, undefined, [
    {
      desc: NoPlayableSourceErrorSchema,
      value: { reason: NoPlayableSourceReason.NOT_CONVERTED },
    },
  ])
}

// The page keeps one Cast connection for its whole life, so the tests share one stand-in for
// Google's library and each leaves it with no TV connected.
const sender = fakeCastSender()

function open(
  getPlayback: (req: GetPlaybackRequest) => unknown = moviePlayback,
  path = '/watch/movie/m1',
) {
  return openPlayerWithCast(sender, getPlayback, path)
}

// Opens the movie, plays to a position and moves it to a TV that plays 4K.
async function castMovie(seconds: number) {
  const opened = await open()
  loadVideo(opened.video)
  playTo(opened.video, seconds)
  const tv = sender.pickTv('Living Room TV')
  tv.receive({ type: 'abilities', abilities: TV_4K })
  await screen.findByText('Playing on Living Room TV')
  return { ...opened, tv }
}

// The video once the panel has made way for it again.
async function videoBackInBrowser() {
  await waitFor(() => expect(screen.queryByText(/Playing on/)).toBeNull())
  const video = await findNativeVideo()
  loadVideo(video)
  return video
}

function tvRequests(getPlayback: { mock: { calls: unknown[][] } }) {
  return getPlayback.mock.calls
    .map(([req]) => req as GetPlaybackRequest)
    .filter(isForTv)
}

let play: ReturnType<typeof stubMediaPlayback>['play']

beforeAll(() => {
  cinemaConfig.castAppId = 'CAFE1234'
  sender.install()
})

afterAll(() => {
  cinemaConfig.castAppId = ''
  sender.uninstall()
})

let consoleInfo: MockInstance<typeof console.info>
let consoleWarn: MockInstance<typeof console.warn>

beforeEach(() => {
  play = stubMediaPlayback().play
  consoleInfo = vi.spyOn(console, 'info').mockImplementation(() => {})
  consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  sender.stop()
  window.localStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('starting a cast', () => {
  it('asks for the title as the TV plays it and starts it there at the current position', async () => {
    const { getPlayback, tv } = await castMovie(754)

    const [request] = tvRequests(getPlayback)
    expect(request!.target?.target).toEqual({ case: 'movieId', value: 'm1' })
    expect(request!.capabilities).toMatchObject({
      videoCodecs: ['h264', 'hevc'],
      // Never the browser's own list, which may name a Dolby codec.
      audioCodecs: ['aac'],
      containers: ['hls'],
      hdr: true,
      dolbyVision: false,
      maxQuality: QualityTier.QUALITY_TIER_4K,
    })
    expect(tv.loads).toHaveLength(1)
    expect(tv.loads[0]).toMatchObject({
      currentTime: 754,
      media: {
        contentId: TV_LINK,
        contentType: 'application/x-mpegurl',
        customData: { key: 'movieId:m1' },
        metadata: {
          metadataType: 0,
          title: 'Dune',
          images: [{ url: 'https://art.test/m1/poster' }],
        },
      },
    })
  })

  it('holds the browser still while the title is on its way to the TV', async () => {
    const { video } = await open()
    loadVideo(video)
    const pause = vi.mocked(HTMLMediaElement.prototype.pause)
    pause.mockClear()

    // The TV has not said what it plays yet.
    sender.pickTv('Living Room TV')

    await waitFor(() => expect(pause).toHaveBeenCalled())
    expect(video).toBeInTheDocument()
    expect(screen.queryByText(/Playing on/)).toBeNull()
  })

  it("stops the browser's video and shows where the title plays", async () => {
    await castMovie(754)

    expect(document.querySelector('video')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Playing on Living Room TV',
    )
    expect(screen.getByRole('heading', { name: 'Dune' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cast' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it("keeps the viewer's own quality cap when it is lower than the TV's picture", async () => {
    window.localStorage.setItem(
      QUALITY_CAP_STORAGE_KEY,
      String(QualityTier.QUALITY_TIER_720P),
    )
    const { getPlayback } = await castMovie(10)

    expect(tvRequests(getPlayback)[0]!.capabilities?.maxQuality).toBe(
      QualityTier.QUALITY_TIER_720P,
    )
  })

  it('sends the episode label and the series poster for an episode', async () => {
    const { video } = await open(
      (req) =>
        playbackResponse({
          series: makeSeries({ id: 's1', title: 'Andor' }),
          episode: create(EpisodeSchema, {
            id: 'e2',
            seasonNumber: 1,
            episodeNumber: 2,
            title: 'That Would Be Me',
          }),
          url: isForTv(req) ? TV_LINK : undefined,
        }),
      '/watch/episode/e2',
    )
    loadVideo(video)
    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await screen.findByText('Playing on Living Room TV')

    expect(tv.loads[0]!.media).toMatchObject({
      customData: { key: 'episodeId:e2' },
      metadata: {
        title: 'Andor',
        subtitle: 'S1 E2 That Would Be Me',
        images: [{ url: 'https://art.test/s1/poster' }],
      },
    })
  })

  it('starts from the saved position when the video has not loaded yet', async () => {
    await open((req) =>
      playbackResponse({
        movie: dune,
        resumeMs: 90_000n,
        url: isForTv(req) ? TV_LINK : undefined,
      }),
    )

    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await screen.findByText('Playing on Living Room TV')

    expect(tv.loads[0]!.currentTime).toBe(90)
  })

  it('puts the next title the viewer opens on the TV, in place of the one it plays', async () => {
    const first = await open()
    const tv = sender.rejoin('Living Room TV', {
      key: 'movieId:m1',
      seconds: 400,
    })
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await screen.findByText('Playing on Living Room TV')
    first.unmount()
    sender.tvLoadsAnother('movieId:other')

    renderPlayer(moviePlayback, '/watch/movie/m1')
    await waitFor(() => expect(tv.loads).toHaveLength(1))

    expect(tv.loads[0]!.media.customData).toMatchObject({ key: 'movieId:m1' })
    expect(
      await screen.findByText('Playing on Living Room TV'),
    ).toBeInTheDocument()
  })

  it('does not count down to the next episode while the TV plays', async () => {
    const { video, router } = await open(
      (req) =>
        playbackResponse({
          series: makeSeries({ id: 's1', title: 'Andor' }),
          episode: create(EpisodeSchema, { id: 'e2', title: 'Two' }),
          nextEpisode: create(EpisodeSchema, { id: 'e3', title: 'Three' }),
          url: isForTv(req) ? TV_LINK : undefined,
        }),
      '/watch/episode/e2',
    )
    loadVideo(video, { durationSeconds: 2700 })
    setPlaying(video, true)
    playTo(video, 2680)
    expect(
      screen.getByRole('region', { name: 'Next episode' }),
    ).toBeInTheDocument()
    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await screen.findByText('Playing on Living Room TV')

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    act(() => vi.advanceTimersByTime(15_000))

    expect(router.state.location.pathname).toBe('/watch/episode/e2')
  })
})

describe('stopping a cast', () => {
  it("resumes in the browser at the TV's position", async () => {
    await castMovie(754)
    act(() => sender.tvAt(1300))
    play.mockClear()

    sender.stop()

    const video = await videoBackInBrowser()
    expect(video.currentTime).toBe(1300)
    expect(play).toHaveBeenCalled()
  })

  it('stays paused in the browser when the TV was paused', async () => {
    await castMovie(754)
    act(() => sender.tvAt(1300, true))
    play.mockClear()

    sender.stop()

    const video = await videoBackInBrowser()
    expect(video.currentTime).toBe(1300)
    expect(play).not.toHaveBeenCalled()
  })

  it('keeps the last position when the TV drops the title before the cast ends', async () => {
    await castMovie(754)
    act(() => sender.tvAt(1300))

    act(() => sender.tvUnloads())
    expect(screen.getByText('Finished on Living Room TV')).toBeInTheDocument()
    sender.stop()

    const video = await videoBackInBrowser()
    expect(video.currentTime).toBe(1300)
  })

  it('goes back to the browser, paused, when another page puts its own title on the TV', async () => {
    const { tv } = await castMovie(754)
    act(() => sender.tvAt(900))
    play.mockClear()

    sender.tvLoadsAnother('movieId:m2')

    const video = await videoBackInBrowser()
    expect(video.currentTime).toBe(900)
    expect(play).not.toHaveBeenCalled()
    // The TV stays with the other page: this one does not load its title again.
    expect(tv.loads).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Cast' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })
})

describe('joining a running cast', () => {
  it('shows the panel without starting the title again after a reload', async () => {
    const { getPlayback } = await open()

    const tv = sender.rejoin('Living Room TV', {
      key: 'movieId:m1',
      seconds: 500,
    })
    expect(
      await screen.findByText('Playing on Living Room TV'),
    ).toBeInTheDocument()
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(document.querySelector('video')).toBeNull()
    expect(tv.loads).toEqual([])
    expect(tvRequests(getPlayback)).toEqual([])
  })

  it("resumes at the TV's position when a joined cast stops", async () => {
    await open()
    sender.rejoin('Living Room TV', { key: 'movieId:m1', seconds: 500 })
    await screen.findByText('Playing on Living Room TV')
    act(() => sender.tvAt(520))

    sender.stop()

    const video = await videoBackInBrowser()
    expect(video.currentTime).toBe(520)
  })
})

describe('a start that is cut short', () => {
  // Connects a TV and waits until the page has asked the server on its behalf.
  async function startOn(
    deviceName: string,
    server = heldForTv(moviePlayback),
  ) {
    const opened = await open(server.getPlayback)
    loadVideo(opened.video)
    const tv = sender.pickTv(deviceName)
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await waitFor(() => expect(tvRequests(opened.getPlayback)).toHaveLength(1))
    return { ...opened, tv, server }
  }

  it('loads nothing on the TV once the viewer has stopped the cast', async () => {
    const { video, tv, server } = await startOn('Garage TV')

    act(() => sender.stop())
    server.release()
    await act(afterAMoment)

    expect(tv.loads).toEqual([])
    expect(video).toBeInTheDocument()
    expect(screen.queryByText(/Playing on/)).toBeNull()
    expect(screen.queryByText("Garage TV can't play this title")).toBeNull()
  })

  it('loads nothing on the TV once the viewer has left the player', async () => {
    const { unmount, tv, server } = await startOn('Garage TV')

    unmount()
    server.release()
    await act(afterAMoment)

    expect(tv.loads).toEqual([])
  })

  it('stays on a cast it joined when its own start then fails', async () => {
    const { tv, server } = await startOn('Attic TV', heldForTv(noVersionForTv))

    // Another tab's load of this title lands while this page's request is still out.
    act(() => sender.tvLoadsAnother('movieId:m1'))
    await screen.findByText('Playing on Attic TV')
    server.release()
    await act(afterAMoment)

    expect(screen.getByText('Playing on Attic TV')).toBeInTheDocument()
    expect(screen.queryByText("Attic TV can't play this title")).toBeNull()
    expect(tv.loads).toEqual([])
  })
})

describe('a cast that another tab started', () => {
  it('is left to that tab when it plays another title', async () => {
    const { video, getPlayback } = await open()
    loadVideo(video)
    playTo(video, 30)
    const pause = vi.spyOn(video, 'pause')

    const tv = sender.rejoin('Living Room TV', {
      key: 'movieId:other',
      seconds: 400,
    })
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await act(afterAMoment)

    expect(tv.loads).toEqual([])
    expect(tvRequests(getPlayback)).toEqual([])
    expect(pause).not.toHaveBeenCalled()
    expect(video).toBeInTheDocument()
    expect(screen.queryByText(/Playing on/)).toBeNull()
  })

  it('is left alone when the TV has not said what it plays yet', async () => {
    const { video, getPlayback } = await open()
    loadVideo(video)

    const tv = sender.rejoin('Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await act(afterAMoment)
    expect(tv.loads).toEqual([])
    expect(tvRequests(getPlayback)).toEqual([])

    // The TV's title arrives after its abilities, and it is this page's.
    act(() => sender.tvLoadsAnother('movieId:m1'))

    expect(
      await screen.findByText('Playing on Living Room TV'),
    ).toBeInTheDocument()
    expect(tv.loads).toEqual([])
  })
})

describe('a TV that cannot play the title', () => {
  it('says so and plays on in the browser when the TV gives up after taking the title', async () => {
    await castMovie(754)
    act(() => sender.tvAt(760))
    play.mockClear()

    act(() => sender.tvFails())

    expect(
      await screen.findByText("Living Room TV can't play this title"),
    ).toBeInTheDocument()
    const video = await videoBackInBrowser()
    expect(video.currentTime).toBe(760)
    expect(play).toHaveBeenCalled()
  })

  it('says so and plays on in the browser when the server has no version for the TV', async () => {
    const { video } = await open(async (req) => {
      if (!isForTv(req)) return moviePlayback(req)
      await afterAMoment()
      throw new ConnectError('no source', Code.FailedPrecondition, undefined, [
        {
          desc: NoPlayableSourceErrorSchema,
          value: { reason: NoPlayableSourceReason.NOT_CONVERTED },
        },
      ])
    })
    loadVideo(video)
    const pause = vi.mocked(HTMLMediaElement.prototype.pause)
    pause.mockClear()
    play.mockClear()

    const tv = sender.pickTv('Bedroom TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })

    expect(
      await screen.findByText("Bedroom TV can't play this title"),
    ).toBeInTheDocument()
    expect(video).toBeInTheDocument()
    expect(pause).toHaveBeenCalled()
    await waitFor(() => expect(play).toHaveBeenCalled())
    expect(screen.queryByText(/Playing on/)).toBeNull()
    expect(tv.loads).toEqual([])
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[cast\] movieId:m1 was not sent to the TV: the server has no version for \{"videoCodecs":\["h264","hevc"\]/,
      ),
    )
  })

  it('says so and plays on in the browser when the TV refuses the title', async () => {
    const { video } = await open(async (req) => {
      if (isForTv(req)) await afterAMoment()
      return moviePlayback(req)
    })
    loadVideo(video)
    play.mockClear()

    const tv = sender.pickTv('Kitchen TV')
    tv.refuseLoads()
    tv.receive({ type: 'abilities', abilities: TV_4K })

    // The TV's player said nothing, so the code is the one Google's library gave this page.
    expect(
      await screen.findByText(
        "Kitchen TV can't play this title (error load_media_failed)",
      ),
    ).toBeInTheDocument()
    expect(tv.loads).toHaveLength(1)
    expect(video).toBeInTheDocument()
    expect(screen.queryByText(/Playing on/)).toBeNull()
    await waitFor(() => expect(play).toHaveBeenCalled())
    expect(consoleInfo).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[cast\] asking Kitchen TV to load movieId:m1, from what the server has for \{"videoCodecs":\["h264","hevc"\]/,
      ),
    )
    expect(consoleWarn).toHaveBeenCalledWith(
      '[cast] Kitchen TV refused to load movieId:m1: load_media_failed',
      'load_media_failed',
    )
  })

  it("shows the TV's own error code once the TV reports why it refused", async () => {
    const { video } = await open()
    loadVideo(video)
    const tv = sender.pickTv('Pantry TV')
    tv.refuseLoads()
    tv.receive({ type: 'abilities', abilities: TV_4K })
    await screen.findByText(
      "Pantry TV can't play this title (error load_media_failed)",
    )

    // The TV's word travels apart from the refusal, and here it comes after.
    act(() =>
      tv.receive({
        type: 'error',
        error: {
          key: 'movieId:m1',
          phase: 'loading',
          code: 905,
          detail: '{"shakaErrorData":{"code":4032}}',
        },
      }),
    )

    expect(
      await screen.findByText("Pantry TV can't play this title (error 905)"),
    ).toBeInTheDocument()
    expect(screen.queryByText(/load_media_failed/)).toBeNull()
    expect(consoleWarn).toHaveBeenCalledWith(
      '[cast] Pantry TV reported an error: {"key":"movieId:m1","phase":"loading","code":905,"detail":"{\\"shakaErrorData\\":{\\"code\\":4032}}"}',
    )
  })

  it("shows the TV's error codes when it gives up after taking the title", async () => {
    const { tv } = await castMovie(754)
    act(() => sender.tvAt(760))

    act(() => {
      tv.receive({
        type: 'error',
        error: { key: 'movieId:m1', phase: 'playing', code: 301, severity: 1 },
      })
      tv.receive({
        type: 'error',
        error: { key: 'movieId:m1', phase: 'playing', code: 102, severity: 2 },
      })
      sender.tvFails()
    })

    expect(
      await screen.findByText(
        "Living Room TV can't play this title (errors 301, 102)",
      ),
    ).toBeInTheDocument()
    await videoBackInBrowser()
  })

  it("leaves out an error the TV reported about another page's title", async () => {
    const { tv } = await castMovie(754)
    act(() => sender.tvAt(760))

    act(() => {
      tv.receive({
        type: 'error',
        error: { key: 'movieId:m2', phase: 'loading', code: 905 },
      })
      sender.tvFails()
    })

    expect(
      await screen.findByText("Living Room TV can't play this title"),
    ).toBeInTheDocument()
  })

  it('says so without asking the server when the TV decodes no video the library stores', async () => {
    const { video, getPlayback } = await open()
    loadVideo(video)

    const tv = sender.pickTv('Den TV')
    tv.receive({
      type: 'abilities',
      abilities: { ...TV_4K, videoCodecs: [], maxWidth: 0, maxHeight: 0 },
    })

    expect(
      await screen.findByText("Den TV can't play this title"),
    ).toBeInTheDocument()
    expect(tvRequests(getPlayback)).toEqual([])
    expect(video).toBeInTheDocument()
    expect(consoleWarn).toHaveBeenCalledWith(
      '[cast] movieId:m1 was not sent to the TV: the TV plays none of the library\'s video, by what it said: {"videoCodecs":[],"hdr":true,"dolbyVision":false,"maxWidth":0,"maxHeight":0}',
    )
  })

  it('says the cast did not start when the server cannot be asked', async () => {
    const { video } = await open((req) => {
      if (!isForTv(req)) return moviePlayback(req)
      throw new ConnectError('down', Code.Unavailable)
    })
    loadVideo(video)

    const tv = sender.pickTv('Living Room TV')
    tv.receive({ type: 'abilities', abilities: TV_4K })

    expect(
      await screen.findByText("Couldn't start playing on the TV"),
    ).toBeInTheDocument()
    expect(video).toBeInTheDocument()
    expect(tv.loads).toEqual([])
  })
})
