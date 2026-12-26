import { create } from '@bufbuild/protobuf'
import {
  AudioTrackSchema,
  EpisodeSchema,
  type AudioTrack,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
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
import { makeSeries } from '#test/support/cinema-catalog'
import {
  findVideo,
  hlsSource,
  makeSubtitleTrack,
  playbackResponse,
  renderPlayer,
} from '#test/support/render-player'
import {
  loadVideo,
  setPlaying,
  stubMediaPlayback,
  textTrackList,
} from '#test/support/video'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

// One subtitle entry of a playlist, as hls.js lists it.
interface PlaylistTrack {
  name: string
  lang: string
  forced: boolean
  default: boolean
  autoselect: boolean
}

interface ErrorData {
  fatal: boolean
  response?: { code: number }
  context?: { type: string }
  frag?: { type: string }
}

type Handler = (event: string, data: unknown) => void

const fake = vi.hoisted(() => ({
  instances: [] as Array<{
    allSubtitleTracks: PlaylistTrack[]
    subtitleTrack: number
    subtitleDisplay: boolean
    media: HTMLVideoElement | null
    destroyed: boolean
    loadedUrl: string | null
    loadStart: {
      option: PlaylistTrack | null
      subtitleTrack: number
      subtitleDisplay: boolean
    } | null
    startPositions: number[]
    readPlaylist: (tracks: PlaylistTrack[]) => void
    emit: (event: string, data?: unknown) => void
  }>,
  supported: true,
}))

vi.mock('hls.js', () => {
  // Like hls.js: until told otherwise, the first variant's load turns on a DEFAULT=YES track.
  class FakeHls {
    static Events = {
      ERROR: 'hlsError',
      MANIFEST_PARSED: 'hlsManifestParsed',
      AUDIO_TRACKS_UPDATED: 'hlsAudioTracksUpdated',
      AUDIO_TRACK_SWITCHED: 'hlsAudioTrackSwitched',
    }
    static isSupported() {
      return fake.supported
    }
    static getMediaSource() {
      return undefined
    }
    audioTracks = []
    audioTrack = -1
    levels = []
    allSubtitleTracks: PlaylistTrack[] = []
    subtitleDisplay = true
    media: HTMLVideoElement | null = null
    destroyed = false
    loadedUrl: string | null = null
    loadStart: (typeof fake.instances)[number]['loadStart'] = null
    startPositions: number[] = []
    private option: PlaylistTrack | null = null
    private selectDefault = true
    private track = -1
    private handlers = new Map<string, Handler[]>()
    constructor() {
      fake.instances.push(this)
    }
    get subtitleTrack() {
      return this.track
    }
    set subtitleTrack(index: number) {
      this.selectDefault = false
      this.track = index
    }
    setSubtitleOption(option: PlaylistTrack) {
      this.selectDefault = false
      this.option = option
    }
    startLoad(startPosition = -1) {
      this.startPositions.push(startPosition)
      if (this.loadStart) {
        return
      }
      this.loadStart = {
        option: this.option,
        subtitleTrack: this.track,
        subtitleDisplay: this.subtitleDisplay,
      }
      if (this.option) {
        this.track = this.allSubtitleTracks.indexOf(this.option)
      } else if (this.selectDefault) {
        this.track = this.allSubtitleTracks.findIndex((track) => track.default)
      }
    }
    loadSource(url: string) {
      this.loadedUrl = url
    }
    attachMedia(video: HTMLVideoElement) {
      this.media = video
    }
    destroy() {
      this.destroyed = true
    }
    removeLevel() {}
    on(event: string, handler: Handler) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler])
    }
    off(event: string, handler: Handler) {
      this.handlers.set(
        event,
        (this.handlers.get(event) ?? []).filter((item) => item !== handler),
      )
    }
    emit(event: string, data: unknown = {}) {
      for (const handler of this.handlers.get(event) ?? []) {
        handler(event, data)
      }
    }
    readPlaylist(tracks: PlaylistTrack[]) {
      this.allSubtitleTracks = tracks
      this.emit(FakeHls.Events.MANIFEST_PARSED)
    }
  }
  return { default: FakeHls }
})

function entry(
  name: string,
  lang: string,
  options: Partial<PlaylistTrack> = {},
): PlaylistTrack {
  return {
    name,
    lang,
    forced: false,
    default: false,
    autoselect: false,
    ...options,
  }
}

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

// Puts these tracks on the video, firing addtrack as browsers do.
function installTextTracks(
  video: HTMLVideoElement,
  tracks: readonly PlaylistTrack[],
): FakeTextTrack[] {
  const textTracks = tracks.map((track) => {
    const textTrack = new FakeTextTrack(track.name, track.lang)
    textTrack.kind = track.forced ? 'forced' : 'subtitles'
    return textTrack
  })
  const list = textTrackList(video) as EventTarget & Record<number, unknown>
  const previous = (list as unknown as { length: number }).length
  for (let index = 0; index < previous; index += 1) {
    Reflect.deleteProperty(list, index)
  }
  textTracks.forEach((track, index) => Object.assign(list, { [index]: track }))
  Object.assign(list, { length: textTracks.length })
  act(() => {
    list.dispatchEvent(new Event('addtrack'))
  })
  return textTracks
}

async function latestHls(count = 1) {
  await waitFor(() => expect(fake.instances.length).toBe(count))
  return fake.instances[count - 1]!
}

// hls.js reads the playlist, the player chooses a track, and the video starts.
async function playlistLoads(tracks: PlaylistTrack[], count = 1) {
  const video = await findVideo()
  const instance = await latestHls(count)
  act(() => instance.readPlaylist(tracks))
  const textTracks = installTextTracks(video, tracks)
  loadVideo(video)
  return { video, instance, textTracks }
}

function rememberSubtitles(enabled: boolean, language: string | null) {
  window.localStorage.setItem(
    SUBTITLE_PREF_STORAGE_KEY,
    JSON.stringify({ enabled, language }),
  )
}

function rememberedSubtitles() {
  return JSON.parse(window.localStorage.getItem(SUBTITLE_PREF_STORAGE_KEY)!)
}

// GetPlayback still signs WebVTT links, which only MP4 file playback reads.
const unusedLink = makeSubtitleTrack({ id: 'link-en', label: 'Link English' })

function renderLibraryTitle(
  options: {
    mainAudioLanguage?: string
    originalLanguage?: string
    audioTracks?: AudioTrack[]
  } = {},
) {
  return renderPlayer(() =>
    playbackResponse({
      sources: [hlsSource()],
      subtitles: [unusedLink],
      ...options,
    }),
  )
}

async function openMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
  return screen.findByRole('option', { name: 'Off' })
}

async function pick(name: string) {
  await openMenu()
  const more = screen.queryByRole('option', { name: /Show more/ })
  if (more && !screen.queryByRole('option', { name })) {
    fireEvent.click(more)
  }
  fireEvent.click(await screen.findByRole('option', { name }))
}

// The setup's matchMedia is a mock that restoring leaves as last set, so every test sets it.
function setTouchScreen(touch: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        matches: touch && query === TOUCH_ONLY_QUERY,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as MediaQueryList,
  )
}

beforeEach(() => {
  setTouchScreen(false)
  stubMediaPlayback()
  fake.instances.length = 0
  fake.supported = true
  window.localStorage.clear()
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('en-US')
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('Player subtitles from the playlist', () => {
  it('hides the subtitles button when the playlist has no tracks', async () => {
    renderLibraryTitle()
    await playlistLoads([])

    expect(screen.queryByRole('button', { name: 'Subtitles' })).toBeNull()
    fireEvent.keyDown(window, { key: 'c' })
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
  })

  it('chooses the remembered track before the stream loads and draws its cues safely', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    rememberSubtitles(true, 'fr')
    renderLibraryTitle()
    const tracks = [
      entry('English', 'en'),
      entry('English SDH', 'en'),
      entry('French', 'fr'),
      entry('French Forced', 'fr', { forced: true }),
    ]
    const { instance, textTracks } = await playlistLoads(tracks)

    expect(instance.loadStart).toEqual({
      option: tracks[2],
      subtitleTrack: -1,
      subtitleDisplay: false,
    })
    expect(instance.subtitleTrack).toBe(2)
    expect(instance.subtitleDisplay).toBe(false)

    // Names show as the playlist gives them.
    await openMenu()
    expect(screen.getByRole('option', { name: 'English' })).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'English SDH' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'French' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'French Forced' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'Show more (1)' }))
    expect(
      await screen.findByRole('option', { name: 'French Forced' }),
    ).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })

    act(() =>
      textTracks[2]!.showCue(
        64,
        66,
        '<i>Bonjour</i> &amp; <img src="x" onerror="alert(1)">bienvenue',
      ),
    )
    const overlay = await screen.findByTestId('subtitle-overlay')
    expect(overlay.querySelector('i')).toHaveTextContent('Bonjour')
    expect(overlay.querySelector('img')).toBeNull()
    expect(overlay).toHaveTextContent('Bonjour & bienvenue')

    // Another track's cues never reach the overlay.
    act(() => textTracks[0]!.showCue(64, 66, 'Hello'))
    expect(overlay).not.toHaveTextContent('Hello')
    expect(screen.queryByRole('option', { name: 'Link English' })).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('never lets hls.js turn on a track by itself', async () => {
    renderLibraryTitle()
    const { instance } = await playlistLoads([
      entry('English', 'en', { default: true, autoselect: true }),
      entry('French Forced', 'fr', { forced: true, autoselect: true }),
    ])

    expect(instance.loadStart).toMatchObject({
      option: null,
      subtitleTrack: -1,
      subtitleDisplay: false,
    })
    expect(instance.subtitleTrack).toBe(-1)
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
  })

  it('shows the forced track in the viewer language while subtitles are off, and C toggles full subtitles', async () => {
    renderLibraryTitle()
    const { instance, textTracks } = await playlistLoads([
      entry('English', 'en'),
      entry('English Forced', 'en', { forced: true, autoselect: true }),
    ])

    expect(instance.subtitleTrack).toBe(1)
    act(() => textTracks[1]!.showCue(1, 6, 'Foreign sign translation'))
    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'Foreign sign translation',
    )

    fireEvent.keyDown(window, { key: 'c' })
    await waitFor(() => expect(instance.subtitleTrack).toBe(0))
    act(() => textTracks[0]!.showCue(1, 6, 'Hello'))
    await waitFor(() =>
      expect(screen.getByTestId('subtitle-overlay')).toHaveTextContent('Hello'),
    )

    fireEvent.keyDown(window, { key: 'C' })
    await waitFor(() => expect(instance.subtitleTrack).toBe(1))

    await pick('Off')
    await waitFor(() => expect(instance.subtitleTrack).toBe(-1))
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
  })

  it('switches tracks from the menu and remembers the language for the next title by its base tag', async () => {
    const series = makeSeries({ id: 's1', title: 'Andor' })
    const episode = (id: string, episodeNumber: number) =>
      create(EpisodeSchema, { id, seasonNumber: 1, episodeNumber, title: id })
    const ep2 = episode('e2', 2)
    renderPlayer(
      (req) =>
        playbackResponse({
          sources: [hlsSource()],
          series,
          episode: req.target?.target.value === 'e2' ? ep2 : episode('e1', 1),
          nextEpisode: req.target?.target.value === 'e2' ? undefined : ep2,
        }),
      '/watch/episode/e1',
    )
    const { instance } = await playlistLoads([
      entry('English', 'en'),
      entry('French (Canada)', 'fr-CA'),
    ])
    expect(instance.subtitleTrack).toBe(-1)

    await pick('French (Canada)')
    await waitFor(() => expect(instance.subtitleTrack).toBe(1))
    expect(rememberedSubtitles()).toMatchObject({
      enabled: true,
      language: 'fr-CA',
    })

    fireEvent.click(screen.getByRole('button', { name: 'Next episode' }))
    const next = await latestHls(2)
    const tracks = [entry('English', 'en'), entry('French', 'fr')]
    act(() => next.readPlaylist(tracks))
    expect(next.loadStart?.option).toBe(tracks[1])
  })

  it('lists English first, pins the active track, and searches every track after Show more', async () => {
    rememberSubtitles(true, 'fr')
    renderLibraryTitle()
    await playlistLoads([
      entry('English', 'en'),
      entry('French', 'fr'),
      entry('German', 'de'),
      entry('Spanish', 'es'),
    ])

    await openMenu()
    expect(screen.getByRole('option', { name: 'English' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'French' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'German' })).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()

    fireEvent.click(screen.getByRole('option', { name: 'Show more (2)' }))
    const search = await screen.findByRole('combobox')
    fireEvent.change(search, { target: { value: 'span' } })
    await waitFor(() =>
      expect(screen.queryByRole('option', { name: 'German' })).toBeNull(),
    )
    fireEvent.click(screen.getByRole('option', { name: 'Spanish' }))
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())

    await openMenu()
    expect(screen.getByRole('option', { name: 'Spanish' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'French' })).toBeNull()
  })

  it('opens straight to the searchable list when no English tracks exist', async () => {
    renderLibraryTitle()
    await playlistLoads([entry('French', 'fr'), entry('German', 'de')])

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    expect(await screen.findByRole('combobox')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'German' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Show more/ })).toBeNull()
  })

  it('moves captions as the controls hide and show, and keeps them in full screen', async () => {
    rememberSubtitles(true, 'en')
    renderLibraryTitle()
    const { video, textTracks } = await playlistLoads([entry('English', 'en')])
    setPlaying(video, true)
    act(() => textTracks[0]!.showCue(1, 5, 'Hello'))

    const overlay = await screen.findByTestId('subtitle-overlay')
    expect(overlay).toHaveAttribute('data-controls-visible', 'true')
    expect(overlay).toHaveClass('bottom-28')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.pointerMove(screen.getByRole('main'))
    act(() => vi.advanceTimersByTime(3_000))
    expect(overlay).toHaveAttribute('data-controls-visible', 'false')
    expect(overlay).toHaveClass('bottom-8')

    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: document.documentElement,
    })
    fireEvent(document, new Event('fullscreenchange'))
    expect(screen.getByTestId('subtitle-overlay')).toBeVisible()
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      value: null,
    })
  })

  it('turns on English subtitles when the original audio is not English', async () => {
    renderLibraryTitle({ originalLanguage: 'ja' })
    const { instance } = await playlistLoads([
      entry('English', 'en'),
      entry('Japanese', 'ja'),
    ])
    expect(instance.loadStart?.option?.name).toBe('English')
  })

  it('keeps subtitles off for other-language audio once the viewer turned them off', async () => {
    const first = renderLibraryTitle({ originalLanguage: 'ja' })
    const { instance } = await playlistLoads([entry('English', 'en')])
    expect(instance.subtitleTrack).toBe(0)
    fireEvent.keyDown(window, { key: 'c' })
    expect(rememberedSubtitles()).toEqual({
      enabled: false,
      language: null,
      foreignAudioEnabled: false,
    })
    first.unmount()

    renderLibraryTitle({ originalLanguage: 'ko' })
    const next = await playlistLoads([entry('English', 'en')], 2)
    expect(next.instance.loadStart?.option).toBeNull()
  })

  it('leaves subtitles off when the main audio is English, though the file starts in another language', async () => {
    renderLibraryTitle({
      originalLanguage: 'ja',
      mainAudioLanguage: 'en',
      audioTracks: [
        create(AudioTrackSchema, { language: 'ja', isDefault: true }),
        create(AudioTrackSchema, { language: 'en' }),
      ],
    })
    const { instance } = await playlistLoads([entry('English', 'en')])
    expect(instance.loadStart?.option).toBeNull()
  })

  it('leaves subtitles off for English audio', async () => {
    renderLibraryTitle({ originalLanguage: 'en' })
    const { instance } = await playlistLoads([entry('English', 'en')])
    expect(instance.loadStart?.option).toBeNull()
  })
})

describe('Player subtitles across stream refreshes', () => {
  it('keeps the playing track by name when a refused stream refreshes, even if tracks moved', async () => {
    renderLibraryTitle()
    const first = await playlistLoads([
      entry('English', 'en'),
      entry('French', 'fr'),
    ])
    await pick('French')
    await waitFor(() => expect(first.instance.subtitleTrack).toBe(1))

    act(() =>
      first.instance.emit('hlsError', {
        fatal: true,
        response: { code: 403 },
      } satisfies ErrorData),
    )
    const next = await latestHls(2)
    expect(first.instance.destroyed).toBe(true)
    // A track added in the Portal comes first now; the viewer keeps French.
    const tracks = [
      entry('Danish', 'da'),
      entry('English', 'en'),
      entry('French', 'fr'),
    ]
    act(() => next.readPlaylist(tracks))
    expect(next.loadStart?.option).toBe(tracks[2])
  })

  it('plays on without a track whose subtitle piece is missing', async () => {
    rememberSubtitles(true, 'en')
    const { getPlayback } = renderLibraryTitle()
    const { video, instance } = await playlistLoads([entry('English', 'en')])
    video.currentTime = 120
    expect(instance.subtitleTrack).toBe(0)

    act(() =>
      instance.emit('hlsError', {
        fatal: true,
        response: { code: 404 },
        frag: { type: 'subtitle' },
      } satisfies ErrorData),
    )
    expect(instance.subtitleTrack).toBe(-1)
    expect(instance.startPositions).toEqual([-1, 120])
    expect(instance.destroyed).toBe(false)
    expect(getPlayback).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Something went wrong/)).toBeNull()
  })

  it('keeps Off when a refreshed stream has a track in the viewer language', async () => {
    const { getPlayback } = renderLibraryTitle()
    const first = await playlistLoads([entry('English', 'en')])
    await pick('English')
    await pick('Off')

    act(() =>
      first.instance.emit('hlsError', {
        fatal: true,
        response: { code: 401 },
      } satisfies ErrorData),
    )
    const next = await latestHls(2)
    act(() => next.readPlaylist([entry('English', 'en')]))
    expect(getPlayback).toHaveBeenCalledTimes(2)
    expect(next.loadStart).toMatchObject({ option: null, subtitleTrack: -1 })
  })

  it('refreshes the stream when an expired subtitle link is refused, and only then', async () => {
    rememberSubtitles(true, 'en')
    let calls = 0
    const { getPlayback } = renderPlayer(() => {
      calls += 1
      // The first link has expired; the fresh one has not.
      return playbackResponse({
        sources: [
          hlsSource(undefined, calls === 1 ? -1000 : 6 * 60 * 60 * 1000),
        ],
      })
    })
    const first = await playlistLoads([entry('English', 'en')])

    // hls.js never gives up on subtitles, so other failures change nothing.
    act(() =>
      first.instance.emit('hlsError', {
        fatal: false,
        response: { code: 404 },
        frag: { type: 'subtitle' },
      } satisfies ErrorData),
    )
    act(() =>
      first.instance.emit('hlsError', {
        fatal: false,
        response: { code: 403 },
        frag: { type: 'main' },
      } satisfies ErrorData),
    )
    expect(getPlayback).toHaveBeenCalledTimes(1)

    // hls.js gives up on a refused subtitle piece at once.
    act(() =>
      first.instance.emit('hlsError', {
        fatal: true,
        response: { code: 403 },
        frag: { type: 'subtitle' },
      } satisfies ErrorData),
    )
    const next = await latestHls(2)
    expect(getPlayback).toHaveBeenCalledTimes(2)
    const tracks = [entry('English', 'en')]
    act(() => next.readPlaylist(tracks))
    expect(next.loadStart?.option).toBe(tracks[0])
    const video = await findVideo()
    installTextTracks(video, tracks)
    loadVideo(video)

    // A fresh link that is refused would be refused again, so the stream keeps playing.
    act(() =>
      next.emit('hlsError', {
        fatal: false,
        response: { code: 401 },
        context: { type: 'subtitleTrack' },
      } satisfies ErrorData),
    )
    expect(getPlayback).toHaveBeenCalledTimes(2)
    expect(next.destroyed).toBe(false)
    expect(screen.queryByText(/Something went wrong/)).toBeNull()
  })
})

describe('Player subtitles on Play now', () => {
  const HOUR_MS = 60 * 60 * 1000
  const relay: PlayerSource = {
    url: 'https://relay.example.test/v1/jobs/j1/index.m3u8?token=a',
    expiresAt: new Date(Date.now() + 6 * HOUR_MS),
  }
  const library: PlayerSource = {
    url: 'http://localhost:4000/cinema/hls/f1/master.m3u8?token=b',
    expiresAt: new Date(Date.now() + 6 * HOUR_MS),
  }

  function renderRelayPlayer(
    onRefreshPlayback: () => Promise<RefreshedPlayback>,
  ) {
    const rootRoute = createRootRoute({
      component: () => (
        <Player
          initialSources={[relay]}
          resumePositionMs={0n}
          onReportProgress={() => {}}
          onRefreshPlayback={onRefreshPlayback}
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

  it('keeps the chosen track when it moves from the relay stream to the library stream', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    renderRelayPlayer(async () => ({
      sources: [library],
      subtitles: [makeSubtitleTrack({ label: 'Link English' })],
      fileId: 'f1',
    }))
    const relayed = await playlistLoads([
      entry('English', 'en'),
      entry('Japanese', 'ja'),
    ])
    await pick('Japanese')
    await waitFor(() => expect(relayed.instance.subtitleTrack).toBe(1))

    act(() => relayed.instance.emit('hlsError', { fatal: true }))
    const next = await latestHls(2)
    expect(next.loadedUrl).toBe(library.url)
    // The library names tracks by its own rule and adds a sidecar track the file lacked.
    const tracks = [
      entry('English SDH', 'en'),
      entry('Japanese Forced', 'ja', { forced: true }),
      entry('Japanese (Japan)', 'ja'),
    ]
    act(() => next.readPlaylist(tracks))
    expect(next.loadStart?.option).toBe(tracks[2])

    await openMenu()
    expect(
      screen.getByRole('option', { name: 'English SDH' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Japanese' })).toBeNull()
    expect(screen.queryByRole('option', { name: 'Link English' })).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('reads cues from Safari native HLS text tracks', async () => {
    fake.supported = false
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''),
    )
    rememberSubtitles(true, 'ja')
    renderRelayPlayer(async () => ({ sources: [relay] }))
    const video = await findVideo()
    await waitFor(() => expect(video).toHaveAttribute('src', relay.url))
    const [english, japanese] = installTextTracks(video, [
      entry('English', 'en'),
      entry('Japanese', 'ja'),
    ])
    loadVideo(video)

    await waitFor(() => expect(japanese!.mode).toBe('hidden'))
    expect(english!.mode).toBe('disabled')
    act(() => japanese!.showCue(10, 12, 'konnichiwa'))
    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'konnichiwa',
    )
    expect(fake.instances).toHaveLength(0)
  })

  it('shows the forced track Safari lists while subtitles are off', async () => {
    fake.supported = false
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''),
    )
    renderLibraryTitle()
    const video = await findVideo()
    const [english, forced] = installTextTracks(video, [
      entry('English', 'en'),
      entry('English Forced', 'en', { forced: true }),
    ])
    loadVideo(video)

    await waitFor(() => expect(forced!.mode).toBe('hidden'))
    expect(english!.mode).toBe('disabled')
  })
})

describe('Player subtitles on touch screens', () => {
  beforeEach(() => setTouchScreen(true))

  it('keeps the remembered track when a failed piece turns it off', async () => {
    rememberSubtitles(true, 'en')
    renderLibraryTitle()
    const { video, instance, textTracks } = await playlistLoads([
      entry('English', 'en'),
    ])
    expect(instance.subtitleTrack).toBe(0)

    act(() =>
      instance.emit('hlsError', {
        fatal: true,
        response: { code: 404 },
        frag: { type: 'subtitle' },
      } satisfies ErrorData),
    )
    // hls.js turns the failed track off, and the browser reports the change.
    textTracks[0]!.mode = 'disabled'
    act(() => {
      video.textTracks.dispatchEvent(new Event('change'))
    })
    expect(instance.subtitleTrack).toBe(-1)
    expect(rememberedSubtitles()).toMatchObject({
      enabled: true,
      language: 'en',
    })
  })

  it('shows the chosen track as browser captions and follows the browser menu', async () => {
    rememberSubtitles(true, 'en')
    renderLibraryTitle()
    const { video, instance, textTracks } = await playlistLoads([
      entry('English', 'en'),
      entry('Japanese', 'ja'),
    ])

    expect(instance.loadStart).toMatchObject({ subtitleDisplay: true })
    expect(instance.subtitleTrack).toBe(0)
    expect(video.querySelectorAll('track')).toHaveLength(0)
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()

    textTracks[1]!.mode = 'showing'
    act(() => {
      video.textTracks.dispatchEvent(new Event('change'))
    })
    await waitFor(() => expect(instance.subtitleTrack).toBe(1))
    expect(rememberedSubtitles()).toMatchObject({
      enabled: true,
      language: 'ja',
    })

    textTracks[1]!.mode = 'disabled'
    act(() => {
      video.textTracks.dispatchEvent(new Event('change'))
    })
    await waitFor(() => expect(instance.subtitleTrack).toBe(-1))
    expect(rememberedSubtitles()).toMatchObject({
      enabled: false,
      language: 'ja',
    })
  })
})

describe('Player subtitles on AirPlay from Safari', () => {
  let wireless = false

  beforeEach(() => {
    wireless = false
    vi.stubGlobal('ManagedMediaSource', class {})
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''),
    )
    Object.defineProperty(
      HTMLMediaElement.prototype,
      'webkitShowPlaybackTargetPicker',
      { configurable: true, value: vi.fn() },
    )
    Object.defineProperty(
      HTMLMediaElement.prototype,
      'webkitCurrentPlaybackTargetIsWireless',
      { configurable: true, get: () => wireless },
    )
  })

  afterEach(() => {
    Reflect.deleteProperty(
      HTMLMediaElement.prototype,
      'webkitShowPlaybackTargetPicker',
    )
    Reflect.deleteProperty(
      HTMLMediaElement.prototype,
      'webkitCurrentPlaybackTargetIsWireless',
    )
  })

  // Safari moves to the native copy of the playlist, whose tracks it lists on its own.
  function startAirPlay(video: HTMLVideoElement, tracks: PlaylistTrack[]) {
    wireless = true
    act(() => {
      video.dispatchEvent(
        new Event('webkitcurrentplaybacktargetiswirelesschanged'),
      )
    })
    return installTextTracks(video, tracks)
  }

  it('sends the chosen track, then Off, to the Apple TV', async () => {
    rememberSubtitles(true, 'ja')
    renderLibraryTitle()
    const tracks = [entry('English', 'en'), entry('Japanese', 'ja')]
    const { video } = await playlistLoads(tracks)

    const [english, japanese] = startAirPlay(video, tracks)
    await waitFor(() => expect(japanese!.mode).toBe('showing'))
    expect(english!.mode).toBe('disabled')

    await pick('Off')
    await waitFor(() => expect(japanese!.mode).toBe('disabled'))
    expect(english!.mode).toBe('disabled')
  })

  it('sends a forced-only title its forced track while subtitles are off', async () => {
    vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('fr-FR')
    renderLibraryTitle()
    const tracks = [
      entry('French Forced', 'fr', { forced: true, autoselect: true }),
    ]
    const { video } = await playlistLoads(tracks)

    const [forced] = startAirPlay(video, tracks)
    await waitFor(() => expect(forced!.mode).toBe('showing'))
  })
})
