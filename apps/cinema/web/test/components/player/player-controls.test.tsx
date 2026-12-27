import { create } from '@bufbuild/protobuf'
import { EpisodeSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import {
  CAST_SENDER_SCRIPT_URL,
  TOUCH_ONLY_QUERY,
} from '#/components/player/constants'
import { cinemaConfig } from '#/config'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

const andor = makeSeries({ id: 's1', title: 'Andor' })
const episodeTwo = create(EpisodeSchema, {
  id: 'e2',
  seasonNumber: 1,
  episodeNumber: 2,
  title: 'That Would Be Me',
})
const episodeThree = create(EpisodeSchema, {
  id: 'e3',
  seasonNumber: 1,
  episodeNumber: 3,
  title: 'Reckoning',
})

function episodePlayback() {
  return playbackResponse({
    series: andor,
    episode: episodeTwo,
    nextEpisode: episodeThree,
  })
}

async function openMovie() {
  const rendered = renderPlayer(() =>
    playbackResponse({ movie: makeMovie({ id: 'm1', title: 'Dune' }) }),
  )
  const video = await findNativeVideo()
  loadVideo(video)
  return { ...rendered, video }
}

let play: ReturnType<typeof stubMediaPlayback>['play']
let pause: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  play = stubMediaPlayback().play
  pause = vi.mocked(HTMLMediaElement.prototype.pause)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Player controls', () => {
  it("shows no Cast button and loads nothing of Google's without a Cast application ID", async () => {
    Object.defineProperty(navigator, 'presentation', {
      configurable: true,
      value: {},
    })
    try {
      await openMovie()

      expect(screen.getByRole('button', { name: 'Full screen' })).toBeVisible()
      expect(screen.queryByRole('button', { name: 'Cast' })).toBeNull()
      expect(
        document.head.querySelector(`script[src="${CAST_SENDER_SCRIPT_URL}"]`),
      ).toBeNull()
    } finally {
      Reflect.deleteProperty(navigator, 'presentation')
    }
  })

  it("shows no Cast button and loads nothing of Google's in a browser that cannot cast", async () => {
    cinemaConfig.castAppId = 'CAFE1234'
    try {
      await openMovie()

      expect(screen.getByRole('button', { name: 'Full screen' })).toBeVisible()
      expect(screen.queryByRole('button', { name: 'Cast' })).toBeNull()
      expect(
        document.head.querySelector(`script[src="${CAST_SENDER_SCRIPT_URL}"]`),
      ).toBeNull()
    } finally {
      cinemaConfig.castAppId = ''
    }
  })

  it('names the movie being watched', async () => {
    await openMovie()

    expect(screen.getByRole('heading', { name: 'Dune' })).toBeInTheDocument()
    expect(screen.getByText('Dune', { selector: 'span' })).toBeVisible()
  })

  it('names the series and episode being watched', async () => {
    renderPlayer(episodePlayback, '/watch/episode/e2')
    await findNativeVideo()

    expect(
      screen.getByRole('heading', { name: 'Andor S1 E2 That Would Be Me' }),
    ).toBeInTheDocument()
  })

  it('plays, pauses, and skips 10 seconds either way', async () => {
    const { video } = await openMovie()
    setPlaying(video, true)
    play.mockClear()

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    expect(pause).toHaveBeenCalled()
    setPlaying(video, false)
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))
    expect(play).toHaveBeenCalled()

    playTo(video, 100)
    fireEvent.click(screen.getByRole('button', { name: 'Forward 10 seconds' }))
    expect(video.currentTime).toBe(110)
    fireEvent.click(screen.getByRole('button', { name: 'Back 10 seconds' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back 10 seconds' }))
    expect(video.currentTime).toBe(90)
  })

  it('changes volume, mutes, and changes speed', async () => {
    const { video } = await openMovie()

    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), {
      target: { value: '0.4' },
    })
    expect(video.volume).toBeCloseTo(0.4)
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    expect(video.muted).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Playback speed' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '1.5x' }))
    expect(video.playbackRate).toBe(1.5)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  it('answers the keyboard shortcuts', async () => {
    const requestFullscreen = vi.fn(async () => {})
    document.documentElement.requestFullscreen = requestFullscreen
    const { video } = await openMovie()
    playTo(video, 60)
    play.mockClear()

    fireEvent.keyDown(window, { key: ' ' })
    expect(play).toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(video.currentTime).toBe(70)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(video.currentTime).toBe(60)
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(video.volume).toBeCloseTo(0.9)
    fireEvent.keyDown(window, { key: 'm' })
    expect(video.muted).toBe(true)
    fireEvent.keyDown(window, { key: 'f' })
    expect(requestFullscreen).toHaveBeenCalled()
  })

  it('previews the hovered time and seeks on release', async () => {
    const { video } = await openMovie()
    const seek = screen.getByRole('slider', { name: 'Seek' })
    vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
    } as DOMRect)

    fireEvent.pointerMove(seek, { clientX: 250 })
    const preview = screen.getByTestId('seek-preview')
    expect(preview).not.toHaveClass('hidden')
    expect(preview).toHaveTextContent('30:00')

    fireEvent.pointerDown(seek, { clientX: 500 })
    fireEvent.pointerUp(seek, { clientX: 500 })
    expect(video.currentTime).toBe(3600)

    fireEvent.pointerLeave(seek)
    expect(preview).toHaveClass('hidden')
  })

  it('hides the controls after 3 seconds of playing without movement', async () => {
    const { video } = await openMovie()
    setPlaying(video, true)
    const main = screen.getByRole('main')
    const overlay = main.querySelector('[data-visible]')!
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    fireEvent.pointerMove(main)
    expect(overlay).toHaveAttribute('data-visible', 'true')
    act(() => vi.advanceTimersByTime(3_000))
    expect(overlay).toHaveAttribute('data-visible', 'false')

    fireEvent.pointerMove(main)
    expect(overlay).toHaveAttribute('data-visible', 'true')
  })

  it('offers the next episode near the end and plays it', async () => {
    const { getPlayback, router } = renderPlayer(
      episodePlayback,
      '/watch/episode/e2',
    )
    const video = await findNativeVideo()
    loadVideo(video, { durationSeconds: 2700 })

    playTo(video, 2600)
    expect(screen.queryByRole('region', { name: 'Next episode' })).toBeNull()
    playTo(video, 2680)
    const card = screen.getByRole('region', { name: 'Next episode' })
    expect(card).toHaveTextContent('S1 E3 Reckoning')
    expect(card).toHaveTextContent('Next episode in 10')

    fireEvent.click(screen.getByRole('button', { name: 'Play now' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/watch/episode/e3'),
    )
    await waitFor(() =>
      expect(getPlayback.mock.calls.at(-1)![0].target?.target).toEqual({
        case: 'episodeId',
        value: 'e3',
      }),
    )
  })

  it('counts down to the next episode while playing, unless dismissed', async () => {
    const { router } = renderPlayer(episodePlayback, '/watch/episode/e2')
    const video = await findNativeVideo()
    loadVideo(video, { durationSeconds: 2700 })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    setPlaying(video, true)

    playTo(video, 2680)
    fireEvent.click(screen.getByRole('button', { name: 'Watch credits' }))
    expect(screen.queryByRole('region', { name: 'Next episode' })).toBeNull()

    // Seeking back out of the credits offers it again.
    playTo(video, 2000)
    playTo(video, 2680)
    act(() => vi.advanceTimersByTime(4_000))
    expect(
      screen.getByRole('region', { name: 'Next episode' }),
    ).toHaveTextContent('Next episode in 6')
    act(() => vi.advanceTimersByTime(6_000))
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toBe('/watch/episode/e3'),
    )
  })

  it('has a next episode button only for episodes with one after them', async () => {
    const { router } = renderPlayer(episodePlayback, '/watch/episode/e2')
    await findNativeVideo()

    fireEvent.click(screen.getByRole('button', { name: 'Next episode' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/watch/episode/e3'),
    )
  })

  it('has no next episode button for movies', async () => {
    await openMovie()

    expect(screen.queryByRole('button', { name: 'Next episode' })).toBeNull()
  })

  it('pauses on a click with a mouse, using its own controls', async () => {
    const { video } = await openMovie()
    setPlaying(video, true)

    expect(video).not.toHaveAttribute('controls')
    expect(video).toHaveAttribute('x-webkit-airplay', 'allow')
    expect(screen.queryByRole('button', { name: 'AirPlay' })).toBeNull()
    fireEvent.click(video)
    expect(pause).toHaveBeenCalled()
  })

  it('shows the AirPlay button in Safari when a target is available', async () => {
    const showPicker = vi.fn()
    let wireless = false
    Object.defineProperty(
      HTMLMediaElement.prototype,
      'webkitShowPlaybackTargetPicker',
      {
        configurable: true,
        value: showPicker,
      },
    )
    Object.defineProperty(
      HTMLMediaElement.prototype,
      'webkitCurrentPlaybackTargetIsWireless',
      {
        configurable: true,
        get: () => wireless,
      },
    )

    try {
      const { video } = await openMovie()
      expect(screen.queryByRole('button', { name: 'AirPlay' })).toBeNull()

      const available = Object.assign(
        new Event('webkitplaybacktargetavailabilitychanged'),
        { availability: 'available' },
      )
      act(() => {
        video.dispatchEvent(available)
      })

      const airplay = screen.getByRole('button', { name: 'AirPlay' })
      expect(airplay).toHaveAttribute('aria-pressed', 'false')
      fireEvent.click(airplay)
      expect(showPicker).toHaveBeenCalledTimes(1)

      wireless = true
      act(() => {
        video.dispatchEvent(
          new Event('webkitcurrentplaybacktargetiswirelesschanged'),
        )
      })
      expect(screen.getByRole('button', { name: 'AirPlay' })).toHaveAttribute(
        'aria-pressed',
        'true',
      )

      const unavailable = Object.assign(
        new Event('webkitplaybacktargetavailabilitychanged'),
        { availability: 'not-available' },
      )
      act(() => {
        video.dispatchEvent(unavailable)
      })
      expect(screen.queryByRole('button', { name: 'AirPlay' })).toBeNull()
    } finally {
      delete (HTMLMediaElement.prototype as unknown as Record<string, unknown>)
        .webkitShowPlaybackTargetPicker
      delete (HTMLMediaElement.prototype as unknown as Record<string, unknown>)
        .webkitCurrentPlaybackTargetIsWireless
    }
  })
})

describe('Player controls on touch screens', () => {
  beforeEach(() => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query === TOUCH_ONLY_QUERY,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    )
  })

  it('uses the browser controls, so a tap never pauses', async () => {
    const { video } = await openMovie()
    setPlaying(video, true)

    expect(video).toHaveAttribute('controls')
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Full screen' })).toBeNull()
    fireEvent.click(video)
    expect(pause).not.toHaveBeenCalled()
  })

  it('keeps Back and the next episode card', async () => {
    const { router } = renderPlayer(episodePlayback, '/watch/episode/e2')
    const video = await findNativeVideo()
    loadVideo(video, { durationSeconds: 2700 })

    expect(screen.getByRole('button', { name: 'Back' })).toBeVisible()
    playTo(video, 2680)
    fireEvent.click(screen.getByRole('button', { name: 'Play now' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/watch/episode/e3'),
    )
  })
})
