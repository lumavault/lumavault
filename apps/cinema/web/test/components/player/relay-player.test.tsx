import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  Player,
  type PlayerSource,
  type RefreshedPlayback,
} from '#/components/player/player'
import { findVideo } from '#test/support/render-player'
import {
  loadVideo,
  playTo,
  setPlaying,
  stubMediaPlayback,
} from '#test/support/video'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type ErrorHandler = (event: string, data: { fatal: boolean }) => void

interface FakeHlsInstance {
  loadSource: ReturnType<typeof vi.fn>
  attachMedia: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
  errorHandlers: ErrorHandler[]
}

const hls = vi.hoisted(() => ({
  instances: [] as FakeHlsInstance[],
  supported: true,
}))

vi.mock('hls.js', () => {
  class FakeHls {
    static Events = {
      ERROR: 'hlsError',
      AUDIO_TRACKS_UPDATED: 'hlsAudioTracksUpdated',
      AUDIO_TRACK_SWITCHED: 'hlsAudioTrackSwitched',
    }
    static isSupported() {
      return hls.supported
    }
    loadSource = vi.fn()
    attachMedia = vi.fn()
    destroy = vi.fn()
    errorHandlers: ErrorHandler[] = []
    audioTracks = []
    audioTrack = -1
    subtitleTracks = []
    subtitleTrack = -1
    off = vi.fn()
    constructor() {
      hls.instances.push(this)
    }
    on(event: string, handler: ErrorHandler) {
      if (event === 'hlsError') {
        this.errorHandlers.push(handler)
      }
    }
  }
  return { default: FakeHls }
})

const HOUR_MS = 60 * 60 * 1000

function relaySource(
  format: PlayerSource['format'],
  url = 'https://relay.example.test/v1/jobs/j1/index.m3u8?token=a',
): PlayerSource {
  return { url, format, expiresAt: new Date(Date.now() + 6 * HOUR_MS) }
}

// Pretends to be Safari (native HLS without MSE hls.js) or Chromium (needs hls.js).
function browserPlaysHls(native: boolean) {
  hls.supported = !native
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
    (type) =>
      native && type === 'application/vnd.apple.mpegurl' ? 'maybe' : '',
  )
}

function renderRelayPlayer(
  source: PlayerSource,
  options: {
    onRefreshPlayback?: () => Promise<RefreshedPlayback>
    onCheckWaiting?: () => Promise<boolean>
  } = {},
) {
  const onRefreshPlayback =
    options.onRefreshPlayback ??
    vi.fn(async () => ({ sources: [source], subtitles: [] }))
  const rootRoute = createRootRoute({
    component: () => (
      <Player
        initialSources={[source]}
        initialSubtitles={[]}
        resumePositionMs={0n}
        onReportProgress={() => {}}
        onRefreshPlayback={onRefreshPlayback}
        relay
        onCheckWaiting={options.onCheckWaiting}
      />
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { onRefreshPlayback }
}

async function latestHls() {
  await waitFor(() => expect(hls.instances.length).toBeGreaterThan(0))
  return hls.instances[hls.instances.length - 1]!
}

beforeEach(() => {
  stubMediaPlayback()
  hls.instances.length = 0
  hls.supported = true
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Player with a relay stream', () => {
  it('plays an HLS link through hls.js in Chromium', async () => {
    browserPlaysHls(false)
    const source = relaySource('hls')
    renderRelayPlayer(source)

    const video = await findVideo()
    const instance = await latestHls()
    expect(instance.loadSource).toHaveBeenCalledWith(source.url)
    expect(instance.attachMedia).toHaveBeenCalledWith(video)
    expect(video).not.toHaveAttribute('src')
  })

  it('plays an HLS link natively in Safari, without hls.js', async () => {
    browserPlaysHls(true)
    const source = relaySource('hls')
    renderRelayPlayer(source)

    const video = await findVideo()
    await waitFor(() => expect(video).toHaveAttribute('src', source.url))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(hls.instances).toHaveLength(0)
  })

  it('plays a direct relay file like a library file', async () => {
    browserPlaysHls(false)
    const source = relaySource(
      'file',
      'https://relay.example.test/v1/jobs/j1/file?token=a',
    )
    renderRelayPlayer(source)

    const video = await findVideo()
    await waitFor(() => expect(video).toHaveAttribute('src', source.url))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(hls.instances).toHaveLength(0)
  })

  it('says the browser cannot play it when hls.js is not supported', async () => {
    browserPlaysHls(false)
    hls.supported = false
    renderRelayPlayer(relaySource('hls'))

    expect(
      await screen.findByRole('heading', {
        name: "Your browser can't play this file.",
      }),
    ).toBeInTheDocument()
  })

  it('shows "Still preparing" while a stalled wait says so', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    browserPlaysHls(true)
    const onCheckWaiting = vi.fn(async () => true)
    renderRelayPlayer(relaySource('hls'), { onCheckWaiting })

    const video = await vi.waitFor(findVideo)
    loadVideo(video)
    setPlaying(video, true)
    fireEvent.waiting(video)

    // Short waits never ask.
    act(() => vi.advanceTimersByTime(4_000))
    expect(onCheckWaiting).not.toHaveBeenCalled()

    act(() => vi.advanceTimersByTime(1_000))
    expect(await screen.findByText('Still preparing')).toBeInTheDocument()
    expect(onCheckWaiting).toHaveBeenCalledTimes(1)

    fireEvent.playing(video)
    await waitFor(() =>
      expect(screen.queryByText('Still preparing')).toBeNull(),
    )
    act(() => vi.advanceTimersByTime(10_000))
    expect(onCheckWaiting).toHaveBeenCalledTimes(1)
  })

  it('keeps quiet while the wait is not stalled', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    browserPlaysHls(true)
    const onCheckWaiting = vi.fn(async () => false)
    renderRelayPlayer(relaySource('hls'), { onCheckWaiting })

    const video = await vi.waitFor(findVideo)
    loadVideo(video)
    setPlaying(video, true)
    fireEvent.waiting(video)
    act(() => vi.advanceTimersByTime(10_000))

    await waitFor(() => expect(onCheckWaiting).toHaveBeenCalledTimes(2))
    expect(screen.queryByText('Still preparing')).toBeNull()
  })

  it('asks for a new link on a stream error and resumes at the same time', async () => {
    browserPlaysHls(false)
    const first = relaySource('hls')
    const second = relaySource(
      'hls',
      'https://relay.example.test/v1/jobs/j1/index.m3u8?token=b',
    )
    const onRefreshPlayback = vi.fn(async () => ({
      sources: [second],
      subtitles: [],
    }))
    renderRelayPlayer(first, { onRefreshPlayback })

    const video = await findVideo()
    const instance = await latestHls()
    loadVideo(video)
    playTo(video, 300)

    // The link has not expired, but a relay link may still be what failed.
    act(() =>
      instance.errorHandlers.forEach((h) => h('hlsError', { fatal: true })),
    )
    await waitFor(() => expect(onRefreshPlayback).toHaveBeenCalledTimes(1))

    await waitFor(() => expect(hls.instances).toHaveLength(2))
    const next = hls.instances[1]!
    expect(next.loadSource).toHaveBeenCalledWith(second.url)
    expect(instance.destroy).toHaveBeenCalled()
    const reloaded = await findVideo()
    expect(reloaded).not.toBe(video)
    loadVideo(reloaded)
    expect(reloaded.currentTime).toBe(300)
  })

  it('shows the error when the new link fails too', async () => {
    browserPlaysHls(false)
    const onRefreshPlayback = vi.fn(async () => ({
      sources: [relaySource('hls')],
      subtitles: [],
    }))
    renderRelayPlayer(relaySource('hls'), { onRefreshPlayback })

    const instance = await latestHls()
    act(() =>
      instance.errorHandlers.forEach((h) => h('hlsError', { fatal: true })),
    )
    await waitFor(() => expect(hls.instances).toHaveLength(2))
    const next = hls.instances[1]!
    act(() => next.errorHandlers.forEach((h) => h('hlsError', { fatal: true })))

    expect(
      await screen.findByRole('heading', {
        name: 'Something went wrong playing this title.',
      }),
    ).toBeInTheDocument()
    expect(onRefreshPlayback).toHaveBeenCalledTimes(1)
  })

  it('shows no frame previews, which would fetch far-off parts first', async () => {
    browserPlaysHls(false)
    renderRelayPlayer(
      relaySource('file', 'https://relay.example.test/v1/jobs/j1/file?token=a'),
    )

    const video = await findVideo()
    loadVideo(video)
    const createElement = vi.spyOn(document, 'createElement')
    fireEvent.pointerMove(await screen.findByRole('slider', { name: 'Seek' }), {
      clientX: 50,
    })

    expect(screen.getByTestId('seek-preview')).not.toHaveClass('hidden')
    expect(createElement).not.toHaveBeenCalledWith('video')
  })

  it('ignores hls.js errors it can recover from', async () => {
    browserPlaysHls(false)
    const { onRefreshPlayback } = renderRelayPlayer(relaySource('hls'))

    const instance = await latestHls()
    act(() =>
      instance.errorHandlers.forEach((h) => h('hlsError', { fatal: false })),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(onRefreshPlayback).not.toHaveBeenCalled()
  })
})
