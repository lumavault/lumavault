import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  SUBTITLE_PREF_STORAGE_KEY,
  TOUCH_ONLY_QUERY,
} from '#/components/player/constants'
import {
  Player,
  type PlayerSource,
  type RefreshedPlayback,
} from '#/components/player/player'
import { findVideo, makeSubtitleTrack } from '#test/support/render-player'
import {
  loadVideo,
  stubMediaPlayback,
  textTrackList,
} from '#test/support/video'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (event: string, data: { fatal?: boolean }) => void

interface FakeHlsInstance {
  subtitleTracks: Array<{ name: string; lang: string; forced: boolean }>
  subtitleTrack: number
  subtitleDisplay: boolean
  emit: (event: string, data?: { fatal?: boolean }) => void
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
      SUBTITLE_TRACKS_UPDATED: 'hlsSubtitleTracksUpdated',
    }
    static isSupported() {
      return hls.supported
    }
    loadSource = vi.fn()
    attachMedia = vi.fn()
    destroy = vi.fn()
    audioTracks = []
    audioTrack = -1
    subtitleTracks: FakeHlsInstance['subtitleTracks'] = []
    subtitleTrack = -1
    subtitleDisplay = true
    handlers = new Map<string, Handler[]>()
    constructor() {
      hls.instances.push(this)
    }
    on(event: string, handler: Handler) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler])
    }
    off(event: string, handler: Handler) {
      this.handlers.set(
        event,
        (this.handlers.get(event) ?? []).filter((item) => item !== handler),
      )
    }
    emit(event: string, data: { fatal?: boolean } = {}) {
      for (const handler of this.handlers.get(event) ?? []) {
        handler(event, data)
      }
    }
  }
  return { default: FakeHls }
})

// A text track as hls.js or Safari creates it from the playlist.
class FakeTextTrack extends EventTarget {
  kind = 'subtitles'
  mode: TextTrackMode = 'disabled'
  activeCues: Array<{ startTime: number; endTime: number; text: string }> = []
  constructor(
    public label: string,
    public language: string,
  ) {
    super()
  }
  showCue(startTime: number, endTime: number, text: string) {
    this.activeCues = [{ startTime, endTime, text }]
    this.dispatchEvent(new Event('cuechange'))
  }
}

// Adds the tracks hls.js or Safari creates from the playlist, firing addtrack as browsers do.
function installTextTracks(video: HTMLVideoElement, tracks: FakeTextTrack[]) {
  const list = textTrackList(video)
  tracks.forEach((track, index) => Object.assign(list, { [index]: track }))
  Object.assign(list, { length: tracks.length })
  act(() => {
    list.dispatchEvent(new Event('addtrack'))
  })
  return list
}

const HOUR_MS = 60 * 60 * 1000
const source: PlayerSource = {
  url: 'https://relay.example.test/v1/jobs/j1/index.m3u8?token=a',
  format: 'hls',
  expiresAt: new Date(Date.now() + 6 * HOUR_MS),
}

function renderRelayPlayer(
  options: {
    initialSubtitles?: SubtitleTrack[]
    onRefreshPlayback?: () => Promise<RefreshedPlayback>
  } = {},
) {
  const rootRoute = createRootRoute({
    component: () => (
      <Player
        initialSources={[source]}
        initialSubtitles={options.initialSubtitles ?? []}
        resumePositionMs={0n}
        onReportProgress={() => {}}
        onRefreshPlayback={
          options.onRefreshPlayback ??
          (async () => ({ sources: [source], subtitles: [] }))
        }
        relay
      />
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
}

// Pretends to be Safari (native HLS) or Chromium (hls.js).
function browserPlaysHls(native: boolean) {
  hls.supported = !native
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
    (type) =>
      native && type === 'application/vnd.apple.mpegurl' ? 'maybe' : '',
  )
}

function preferLanguage(language: string) {
  window.localStorage.setItem(
    SUBTITLE_PREF_STORAGE_KEY,
    JSON.stringify({ enabled: true, language }),
  )
}

async function latestHls(count = 1) {
  await waitFor(() => expect(hls.instances.length).toBe(count))
  return hls.instances[count - 1]!
}

// The relay playlist names English and Japanese; hls.js reports them once it reads it.
async function streamListsTracks(count = 1) {
  const video = await findVideo()
  const english = new FakeTextTrack('English', 'en')
  const japanese = new FakeTextTrack('Japanese', 'ja')
  installTextTracks(video, [english, japanese])
  const instance = await latestHls(count)
  instance.subtitleTracks = [
    { name: 'English', lang: 'en', forced: false },
    { name: 'Japanese', lang: 'ja', forced: false },
  ]
  act(() => instance.emit('hlsSubtitleTracksUpdated'))
  return { video, instance, english, japanese }
}

beforeEach(() => {
  stubMediaPlayback()
  hls.instances.length = 0
  hls.supported = true
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Player with relay HLS subtitles', () => {
  it('lists the stream tracks, picks one by preference, and draws its cues', async () => {
    browserPlaysHls(false)
    preferLanguage('en')
    renderRelayPlayer()
    const { video, instance, english } = await streamListsTracks()
    loadVideo(video)

    await waitFor(() => expect(instance.subtitleTrack).toBe(0))
    expect(instance.subtitleDisplay).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    expect(
      await screen.findByRole('option', { name: 'English' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: 'Show more (1)' }))
    expect(
      await screen.findByRole('option', { name: 'Japanese' }),
    ).toBeInTheDocument()

    // Cues sit on the source timeline, so a cue at 64 seconds shows mid-file.
    act(() => english.showCue(64, 66, '<i>Hello</i> there'))
    const overlay = await screen.findByTestId('subtitle-overlay')
    expect(overlay.querySelector('i')).toHaveTextContent('Hello')
    expect(overlay).toHaveTextContent('Hello there')

    fireEvent.click(screen.getByRole('option', { name: 'Japanese' }))
    await waitFor(() => expect(instance.subtitleTrack).toBe(1))
  })

  it('uses library tracks instead when the relay reply has them', async () => {
    browserPlaysHls(false)
    preferLanguage('en')
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('WEBVTT\n', { status: 200 }))
    const library = makeSubtitleTrack({
      id: 'lib-en',
      language: 'en',
      label: 'Library English',
    })
    renderRelayPlayer({ initialSubtitles: [library] })
    const { video, instance } = await streamListsTracks()
    loadVideo(video)

    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(library.url, expect.anything()),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    expect(
      await screen.findByRole('option', { name: 'Library English' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Japanese' })).toBeNull()
    expect(instance.subtitleTrack).toBe(-1)
  })

  it('keeps the chosen language when a reload brings library tracks', async () => {
    browserPlaysHls(false)
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('WEBVTT\n', { status: 200 }))
    const libraryEn = makeSubtitleTrack({ id: 'lib-en', language: 'en' })
    const libraryJa = makeSubtitleTrack({ id: 'lib-ja', language: 'ja' })
    renderRelayPlayer({
      onRefreshPlayback: async () => ({
        sources: [source],
        subtitles: [libraryEn, libraryJa],
      }),
    })
    const { video, instance } = await streamListsTracks()
    loadVideo(video)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    fireEvent.click(
      await screen.findByRole('option', { name: 'Show more (1)' }),
    )
    fireEvent.click(await screen.findByRole('option', { name: 'Japanese' }))
    await waitFor(() => expect(instance.subtitleTrack).toBe(1))

    // A fatal stream error makes the player fetch a fresh reply, now with library tracks.
    act(() => instance.emit('hlsError', { fatal: true }))
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(libraryJa.url, expect.anything()),
    )
    expect(fetchSpy).not.toHaveBeenCalledWith(libraryEn.url, expect.anything())
  })

  it('reads cues from Safari native HLS text tracks', async () => {
    browserPlaysHls(true)
    preferLanguage('ja')
    renderRelayPlayer()
    const video = await findVideo()
    const english = new FakeTextTrack('English', 'en')
    const japanese = new FakeTextTrack('Japanese', 'ja')
    await waitFor(() => expect(video).toHaveAttribute('src', source.url))
    installTextTracks(video, [english, japanese])
    loadVideo(video)

    await waitFor(() => expect(japanese.mode).toBe('hidden'))
    expect(english.mode).toBe('disabled')
    act(() => japanese.showCue(10, 12, 'konnichiwa'))
    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'konnichiwa',
    )
    expect(hls.instances).toHaveLength(0)
  })
})

describe('Player with relay HLS subtitles on touch screens', () => {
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

  it('shows the chosen track as browser captions and follows the browser menu', async () => {
    browserPlaysHls(false)
    preferLanguage('en')
    renderRelayPlayer()
    const { video, instance, japanese } = await streamListsTracks()
    loadVideo(video)

    await waitFor(() => expect(instance.subtitleTrack).toBe(0))
    expect(instance.subtitleDisplay).toBe(true)
    expect(video.querySelectorAll('track')).toHaveLength(0)
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()

    // The viewer picks Japanese in the browser's caption menu.
    japanese.mode = 'showing'
    act(() => {
      video.textTracks.dispatchEvent(new Event('change'))
    })
    await waitFor(() => expect(instance.subtitleTrack).toBe(1))
    expect(
      JSON.parse(window.localStorage.getItem(SUBTITLE_PREF_STORAGE_KEY)!),
    ).toMatchObject({ enabled: true, language: 'ja' })
  })
})
