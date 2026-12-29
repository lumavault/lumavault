import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import {
  AudioTrackSchema,
  EpisodeSchema,
  PlaybackSourceSchema,
  QualityTier,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import {
  AUDIO_LANGUAGE_STORAGE_KEY,
  TOUCH_ONLY_QUERY,
} from '#/components/player/constants'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
import {
  findVideo,
  playbackResponse,
  renderPlayer,
} from '#test/support/render-player'
import { loadVideo, playTo, stubMediaPlayback } from '#test/support/video'
import Hls from 'hls.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

interface FakeHlsTrack {
  id: number
  name: string
  lang?: string
  default: boolean
  audioCodec?: string
  channels?: string
}

class FakeHls {
  static instances: FakeHls[] = []
  static supported = true
  static Events = {
    ERROR: 'hlsError',
    MANIFEST_PARSED: 'hlsManifestParsed',
    AUDIO_TRACKS_UPDATED: 'hlsAudioTracksUpdated',
    AUDIO_TRACK_SWITCHED: 'hlsAudioTrackSwitched',
  }
  static ErrorTypes = {
    NETWORK_ERROR: 'networkError',
    MEDIA_ERROR: 'mediaError',
  }

  static isSupported() {
    return FakeHls.supported
  }
  static getMediaSource() {
    return undefined
  }

  listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  loadedUrl: string | null = null
  attachedVideo: HTMLVideoElement | null = null
  media: HTMLVideoElement | null = null
  destroyed = false
  audioTracks: FakeHlsTrack[] = []
  levels: Array<{ audioGroups?: string[] }> = []
  allSubtitleTracks = []
  subtitleTrack = -1
  subtitleDisplay = true
  loadStarted = false
  private _audioTrack = 0

  constructor(
    public config: {
      autoStartLoad?: boolean
      preferManagedMediaSource?: boolean
    } = {},
  ) {
    FakeHls.instances.push(this)
  }

  removeLevel(index: number) {
    this.levels.splice(index, 1)
  }

  startLoad() {
    this.loadStarted = true
  }

  get audioTrack() {
    return this._audioTrack
  }

  set audioTrack(index: number) {
    this._audioTrack = index
    this.emit(FakeHls.Events.AUDIO_TRACK_SWITCHED, { id: index })
  }

  on(event: string, fn: (...args: unknown[]) => void) {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(fn)
  }

  off(event: string, fn: (...args: unknown[]) => void) {
    this.listeners.get(event)?.delete(fn)
  }

  emit(event: string, data: unknown) {
    for (const fn of this.listeners.get(event) ?? []) {
      fn(event, data)
    }
  }

  loadSource(url: string) {
    this.loadedUrl = url
  }

  // Like hls.js, which clears every source child while it attaches.
  attachMedia(video: HTMLVideoElement) {
    this.attachedVideo = video
    this.media = video
    // Like hls.js, a ManagedMediaSource attach turns remote playback off.
    if (this.config.preferManagedMediaSource) {
      video.disableRemotePlayback = true
    }
    video.querySelectorAll('source').forEach((source) => source.remove())
  }

  destroy() {
    this.destroyed = true
  }
}

vi.mock('hls.js', () => {
  return {
    default: new Proxy(function () {}, {
      construct(_target, args) {
        return Reflect.construct(FakeHls, args)
      },
      get(_target, prop) {
        return Reflect.get(FakeHls, prop)
      },
    }),
  }
})

function hlsSource(url = 'http://localhost:8080/v1/objects/o1/master.m3u8') {
  return create(PlaybackSourceSchema, {
    url,
    mimeType: 'application/vnd.apple.mpegurl',
    expiresAt: timestampFromDate(new Date(Date.now() + 6 * 60 * 60 * 1000)),
  })
}

const twoAudioTracks = [
  { id: 0, name: 'English', lang: 'en', default: true },
  { id: 1, name: 'Japanese', lang: 'ja', default: false },
]

beforeEach(() => {
  FakeHls.instances = []
  FakeHls.supported = true
  window.localStorage.clear()
  stubMediaPlayback()
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }) as unknown as MediaQueryList,
  )
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
    () => '',
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

// Audio languages remembered per movie or series, by title key.
function storedAudioChoices(): Record<string, string> {
  return JSON.parse(
    window.localStorage.getItem(AUDIO_LANGUAGE_STORAGE_KEY) ?? '{}',
  ) as Record<string, string>
}

describe('HLS playback and audio track selection', () => {
  it('attaches hls.js for HLS sources without native support and destroys on unmount', async () => {
    const { router } = renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        movie: makeMovie({ id: 'm1', title: 'Spirited Away' }),
      }),
    )

    const video = await findVideo()
    expect(video).not.toHaveAttribute('src')
    expect(FakeHls.instances).toHaveLength(1)
    const hls = FakeHls.instances[0]!
    expect(hls.loadedUrl).toBe(
      'http://localhost:8080/v1/objects/o1/master.m3u8',
    )
    expect(hls.attachedVideo).toBe(video)
    expect(hls.destroyed).toBe(false)

    await router.navigate({ to: '/' })
    expect(hls.destroyed).toBe(true)
  })

  it('does not treat HLS loadedmetadata with videoWidth 0 as an unsupported stream', async () => {
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        resumeMs: 45_000n,
        movie: makeMovie({ id: 'm-hls-0', title: 'Silicon Valley' }),
      }),
    )

    const video = await findVideo()
    loadVideo(video, { videoWidth: 0 })

    expect(screen.queryByText("Your browser can't play this file.")).toBeNull()
    expect(video).toBeInTheDocument()
    expect(video.currentTime).toBe(45)
  })

  it('refreshes the stream on fatal 401/403 hls.js network error and destroys the old instance', async () => {
    let calls = 0
    const { getPlayback } = renderPlayer(() => {
      calls += 1
      return playbackResponse({
        sources: [
          hlsSource(
            calls === 1 ? 'http://gw/stale.m3u8' : 'http://gw/fresh.m3u8',
          ),
        ],
      })
    })

    const firstVideo = await findVideo()
    loadVideo(firstVideo)
    playTo(firstVideo, 120)
    const firstHls = FakeHls.instances[0]!

    act(() => {
      firstHls.emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.NETWORK_ERROR,
        response: { code: 401 },
      })
    })

    await waitFor(() => expect(getPlayback).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(FakeHls.instances).toHaveLength(2))
    expect(firstHls.destroyed).toBe(true)
    expect(FakeHls.instances[1]!.loadedUrl).toBe('http://gw/fresh.m3u8')

    const secondVideo = await findVideo()
    loadVideo(secondVideo)
    expect(secondVideo.currentTime).toBe(120)
  })

  it('shows an error when a refreshed hls.js stream is still rejected', async () => {
    const { getPlayback } = renderPlayer(() =>
      playbackResponse({ sources: [hlsSource('http://gw/denied.m3u8')] }),
    )
    await findVideo()
    const rejected = {
      fatal: true,
      type: Hls.ErrorTypes.NETWORK_ERROR,
      response: { code: 403 },
    }

    act(() => {
      FakeHls.instances[0]!.emit(Hls.Events.ERROR, rejected)
    })
    await waitFor(() => expect(FakeHls.instances).toHaveLength(2))
    act(() => {
      FakeHls.instances[1]!.emit(Hls.Events.ERROR, rejected)
    })

    expect(
      await screen.findByText('Something went wrong playing this title.'),
    ).toBeTruthy()
    expect(getPlayback).toHaveBeenCalledTimes(2)
  })

  it('shows an error with Retry when hls.js hits a fatal media error', async () => {
    const { getPlayback } = renderPlayer(() =>
      playbackResponse({ sources: [hlsSource('http://gw/master.m3u8')] }),
    )
    const video = await findVideo()
    loadVideo(video)
    playTo(video, 90)

    act(() => {
      FakeHls.instances[0]!.emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.MEDIA_ERROR,
      })
    })

    expect(
      await screen.findByRole('button', { name: 'Retry' }),
    ).toBeInTheDocument()
    expect(getPlayback).toHaveBeenCalledTimes(1)
  })

  it("says the browser can't play a title whose codecs hls.js refuses", async () => {
    const { getPlayback } = renderPlayer(() =>
      playbackResponse({ sources: [hlsSource()] }),
    )
    await findVideo()
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1))

    act(() => {
      FakeHls.instances[0]!.emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.MEDIA_ERROR,
        details: 'manifestIncompatibleCodecsError',
      })
    })

    expect(
      await screen.findByRole('heading', {
        name: "Your browser can't play this file.",
      }),
    ).toBeInTheDocument()
    expect(getPlayback).toHaveBeenCalledTimes(1)
  })

  it('previews an HLS title from its I-frame playlist', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 404 })),
    )
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('VideoDecoder', class {})

    renderPlayer(() =>
      playbackResponse({ sources: [hlsSource('http://gw/master.m3u8')] }),
    )

    const video = await findVideo()
    loadVideo(video)

    const seek = screen.getByRole('slider', { name: 'Seek' })
    vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      width: 1000,
    } as DOMRect)

    fireEvent.pointerMove(seek, { clientX: 250 })

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('http://gw/master.m3u8', {
        signal: expect.any(AbortSignal),
      }),
    )
  })

  it('shows audio selector only when 2+ tracks exist and switches without remounting video', async () => {
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        movie: makeMovie({ id: 'm1', title: 'Dune' }),
      }),
    )

    const video = await findVideo()
    loadVideo(video)
    playTo(video, 300)
    const hls = FakeHls.instances[0]!

    // Single track: button is hidden.
    hls.audioTracks = [{ id: 0, name: 'English', lang: 'en', default: true }]
    act(() => {
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })
    expect(screen.queryByRole('button', { name: 'Audio track' })).toBeNull()

    // Two tracks: button appears and switching does not remount video or reset time.
    hls.audioTracks = twoAudioTracks
    act(() => {
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })

    const button = await screen.findByRole('button', { name: 'Audio track' })
    fireEvent.click(button)
    const jaOption = await screen.findByRole('menuitemradio', {
      name: 'Japanese',
    })
    fireEvent.click(jaOption)

    expect(hls.audioTrack).toBe(1)
    expect(storedAudioChoices()).toEqual({ 'movie:m1': 'ja' })
    expect(await findVideo()).toBe(video)
    expect(video.currentTime).toBe(300)
  })

  it('plays only the stereo group of a master with an AAC fallback and lists each language once', async () => {
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        movie: makeMovie({ id: 'm1', title: 'Dune' }),
        audioTracks: [
          create(AudioTrackSchema, {
            streamIndex: 1,
            language: 'en',
            label: 'English',
            codec: 'eac3',
            channels: 6,
            isDefault: true,
          }),
          create(AudioTrackSchema, {
            streamIndex: 2,
            language: 'fr',
            label: 'French',
            codec: 'aac',
            channels: 2,
          }),
        ],
      }),
    )
    const video = await findVideo()
    loadVideo(video)
    const hls = FakeHls.instances[0]!
    expect(hls.config.autoStartLoad).toBe(false)

    hls.levels = [{ audioGroups: ['surround'] }, { audioGroups: ['stereo'] }]
    act(() => {
      hls.emit(Hls.Events.MANIFEST_PARSED, {})
    })
    expect(hls.levels).toEqual([{ audioGroups: ['stereo'] }])
    expect(hls.loadStarted).toBe(true)

    // hls.js lists only the playing variant's group, so each track appears once.
    hls.audioTracks = [
      {
        id: 0,
        name: 'English (5.1)',
        lang: 'en',
        default: true,
        channels: '6',
      },
      {
        id: 1,
        name: 'French (Stereo)',
        lang: 'fr',
        default: false,
        channels: '2',
      },
    ]
    act(() => {
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Audio track' }))
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('English'),
      expect.stringContaining('French'),
    ])
  })

  it('keeps every variant of a master with one audio group', async () => {
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        movie: makeMovie({ id: 'm1', title: 'Dune' }),
      }),
    )
    loadVideo(await findVideo())
    const hls = FakeHls.instances[0]!
    hls.levels = [{ audioGroups: ['audio'] }, { audioGroups: ['audio'] }]
    act(() => {
      hls.emit(Hls.Events.MANIFEST_PARSED, {})
    })
    expect(hls.levels).toHaveLength(2)
    expect(hls.loadStarted).toBe(true)
  })

  it('keeps an audio switch for the rest of the series using the base BCP-47 subtag', async () => {
    window.localStorage.setItem(
      AUDIO_LANGUAGE_STORAGE_KEY,
      JSON.stringify({ 'series:s1': 'ja-JP' }),
    )

    const series = makeSeries({ id: 's1', title: 'Andor' })
    const ep2 = create(EpisodeSchema, {
      id: 'e2',
      seasonNumber: 1,
      episodeNumber: 2,
      title: 'Ep 2',
    })
    const ep3 = create(EpisodeSchema, {
      id: 'e3',
      seasonNumber: 1,
      episodeNumber: 3,
      title: 'Ep 3',
    })

    renderPlayer((req) => {
      const isEp3 =
        req.target?.target.case === 'episodeId' &&
        req.target.target.value === 'e3'
      return playbackResponse({
        sources: [
          hlsSource(isEp3 ? 'http://gw/ep3.m3u8' : 'http://gw/ep2.m3u8'),
        ],
        series,
        episode: isEp3 ? ep3 : ep2,
        nextEpisode: isEp3 ? undefined : ep3,
        audioTracks: [
          create(AudioTrackSchema, {
            id: 't1',
            streamIndex: 0,
            language: 'en-US',
            label: 'English',
            isDefault: true,
          }),
          create(AudioTrackSchema, {
            id: 't2',
            streamIndex: 1,
            language: 'ja',
            label: 'Japanese',
            isDefault: false,
          }),
        ],
      })
    }, '/watch/episode/e2')

    const video1 = await findVideo()
    loadVideo(video1)
    const hls1 = FakeHls.instances[0]!
    hls1.audioTracks = twoAudioTracks
    act(() => {
      hls1.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls1.audioTracks,
      })
    })
    expect(hls1.audioTrack).toBe(1)

    // Switch to episode 3; the series choice 'ja-JP' still matches 'ja'.
    fireEvent.click(screen.getByRole('button', { name: 'Next episode' }))
    await waitFor(() => expect(FakeHls.instances).toHaveLength(2))
    const hls2 = FakeHls.instances[1]!
    hls2.audioTracks = twoAudioTracks
    act(() => {
      hls2.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls2.audioTracks,
      })
    })
    expect(hls2.audioTrack).toBe(1)
  })

  it('keeps a second track of the same language when the quality changes', async () => {
    renderPlayer((req) =>
      playbackResponse({
        sources: [hlsSource(`http://gw/${req.capabilities?.maxQuality}.m3u8`)],
        qualityTiers: [
          QualityTier.QUALITY_TIER_1080P,
          QualityTier.QUALITY_TIER_720P,
        ],
      }),
    )
    const tracks = [
      { id: 0, name: 'English', lang: 'en', default: true },
      { id: 1, name: 'Commentary', lang: 'en', default: false },
    ]
    const listTracks = (hls: FakeHls) => {
      hls.audioTracks = tracks
      act(() => {
        hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, { audioTracks: tracks })
      })
    }
    loadVideo(await findVideo())
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1))
    const first = FakeHls.instances[0]!
    listTracks(first)
    act(() => {
      first.audioTrack = 1
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Quality' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '720p' }))
    await waitFor(() => expect(FakeHls.instances).toHaveLength(2))
    const second = FakeHls.instances[1]!
    listTracks(second)

    expect(second.audioTrack).toBe(1)
  })

  it('renders floating audio selector on touch-only non-Safari browsers when hls.js is active', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query === TOUCH_ONLY_QUERY,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    )

    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
      }),
    )

    const video = await findVideo()
    loadVideo(video)
    const hls = FakeHls.instances[0]!
    hls.audioTracks = twoAudioTracks
    act(() => {
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })

    const audioBtn = await screen.findByRole('button', { name: 'Audio track' })
    expect(audioBtn).toBeVisible()
    fireEvent.click(audioBtn)
    fireEvent.click(
      await screen.findByRole('menuitemradio', { name: 'Japanese' }),
    )
    expect(hls.audioTrack).toBe(1)
  })

  it('enriches hls.js tracks with AudioTrack metadata and Intl.DisplayNames', async () => {
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        audioTracks: [
          create(AudioTrackSchema, {
            id: 'a0',
            streamIndex: 0,
            language: 'en',
            label: '',
            codec: 'aac',
            channels: 6,
            isDefault: true,
          }),
          create(AudioTrackSchema, {
            id: 'a1',
            streamIndex: 1,
            language: 'ja',
            label: '',
            codec: 'aac',
            channels: 2,
            isDefault: false,
          }),
        ],
      }),
    )

    const video = await findVideo()
    loadVideo(video)
    const hls = FakeHls.instances[0]!
    hls.audioTracks = [
      { id: 0, name: '', lang: 'en', default: true },
      { id: 1, name: '', lang: 'ja', default: false },
    ]
    act(() => {
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Audio track' }))
    expect(
      await screen.findByRole('menuitemradio', { name: 'English (5.1)' }),
    ).toHaveAttribute('aria-checked', 'true')
    expect(
      await screen.findByRole('menuitemradio', {
        name: 'Japanese (Stereo)',
      }),
    ).toBeInTheDocument()
  })

  it('supports Safari video.audioTracks fallback and hides floating button on touch Safari', async () => {
    FakeHls.supported = false
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) => (type === 'application/vnd.apple.mpegurl' ? 'probably' : ''),
    )

    const target = new EventTarget()
    const items = [
      {
        id: '0',
        kind: 'main',
        label: 'English',
        language: 'en',
        enabled: true,
      },
      {
        id: '1',
        kind: 'main',
        label: 'French',
        language: 'fr',
        enabled: false,
      },
    ]
    const list = Object.assign(target, {
      get length() {
        return items.length
      },
      0: items[0]!,
      1: items[1]!,
    })
    Object.defineProperty(HTMLVideoElement.prototype, 'audioTracks', {
      configurable: true,
      get: () => list,
    })

    try {
      renderPlayer(() =>
        playbackResponse({
          sources: [hlsSource()],
          movie: makeMovie({ id: 'm1', title: 'Dune' }),
        }),
      )

      const video = await findVideo()
      loadVideo(video)
      expect(FakeHls.instances).toHaveLength(0)

      fireEvent.click(
        await screen.findByRole('button', { name: 'Audio track' }),
      )
      fireEvent.click(
        await screen.findByRole('menuitemradio', { name: 'French' }),
      )
      expect(items[0]!.enabled).toBe(false)
      expect(items[1]!.enabled).toBe(true)
      expect(storedAudioChoices()).toEqual({ 'movie:m1': 'fr' })
    } finally {
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)
        .audioTracks
    }
  })

  it('prefers hls.js even when Chromium reports maybe for canPlayType HLS and formats raw language names', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
      (type) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''),
    )

    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        audioTracks: [
          create(AudioTrackSchema, {
            id: 'a-tr',
            streamIndex: 1,
            language: 'tr',
            label: '',
            codec: 'aac',
            channels: 2,
            isDefault: true,
          }),
          create(AudioTrackSchema, {
            id: 'a-en',
            streamIndex: 2,
            language: 'en',
            label: '',
            codec: 'aac',
            channels: 6,
            isDefault: false,
          }),
        ],
      }),
    )

    const video = await findVideo()
    expect(video.getAttribute('src')).toBeNull()
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1))

    const hls = FakeHls.instances[0]!
    act(() => {
      hls.audioTracks = [
        { id: 0, name: 'tr', lang: 'tr', default: true },
        { id: 1, name: 'en', lang: 'en', default: false },
      ]
      hls.audioTrack = 0
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Audio track' }))
    expect(
      await screen.findByRole('menuitemradio', { name: 'English (5.1)' }),
    ).toHaveAttribute('aria-checked', 'true')
    expect(
      await screen.findByRole('menuitemradio', {
        name: 'Turkish (Stereo)',
      }),
    ).toBeInTheDocument()
  })

  it('falls back to ffprobe default when neither saved language nor English is present, then first track', async () => {
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        audioTracks: [
          create(AudioTrackSchema, {
            id: 'a-fr',
            streamIndex: 1,
            language: 'fr',
            label: '',
            codec: 'aac',
            channels: 2,
            isDefault: false,
          }),
          create(AudioTrackSchema, {
            id: 'a-ja',
            streamIndex: 2,
            language: 'ja',
            label: '',
            codec: 'aac',
            channels: 6,
            isDefault: true,
          }),
        ],
      }),
    )

    await findVideo()
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1))
    const hls = FakeHls.instances[0]!
    act(() => {
      hls.audioTracks = [
        { id: 0, name: 'fr', lang: 'fr', default: false },
        { id: 1, name: 'ja', lang: 'ja', default: true },
      ]
      hls.audioTrack = 0
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })

    expect(hls.audioTrack).toBe(1)
    fireEvent.click(await screen.findByRole('button', { name: 'Audio track' }))
    expect(
      await screen.findByRole('menuitemradio', { name: 'Japanese (5.1)' }),
    ).toHaveAttribute('aria-checked', 'true')
  })

  it('starts in the original language before English and the default track', async () => {
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        originalLanguage: 'ja',
      }),
    )

    await findVideo()
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1))
    const hls = FakeHls.instances[0]!
    act(() => {
      hls.audioTracks = [
        { id: 0, name: 'English', lang: 'en', default: true },
        { id: 1, name: 'Japanese', lang: 'ja', default: false },
      ]
      hls.audioTrack = 0
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })

    expect(hls.audioTrack).toBe(1)
  })

  describe("a title's main audio", () => {
    const RRR = makeMovie({ id: 'rrr', title: 'RRR' })
    const telugu = { name: 'Telugu', lang: 'te', default: true }
    const hindi = { name: 'Hindi', lang: 'hi', default: false }
    const english = { name: 'English', lang: 'en', default: false }

    // Opens a title, reads its playlist, and returns the language it starts in.
    async function startingLanguage(
      playback: Parameters<typeof playbackResponse>[0],
      tracks: Array<Omit<FakeHlsTrack, 'id'>>,
    ) {
      renderPlayer(() =>
        playbackResponse({ sources: [hlsSource()], ...playback }),
      )
      await findVideo()
      await waitFor(() => expect(FakeHls.instances).toHaveLength(1))
      const hls = FakeHls.instances[0]!
      act(() => {
        hls.audioTracks = tracks.map((track, id) => ({ id, ...track }))
        hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
          audioTracks: hls.audioTracks,
        })
      })
      return hls.audioTracks[hls.audioTrack]!.lang
    }

    it('starts before the original language', async () => {
      expect(
        await startingLanguage(
          { movie: RRR, originalLanguage: 'te', mainAudioLanguage: 'hi' },
          [telugu, hindi],
        ),
      ).toBe('hi')
    })

    it("gives way to the viewer's own pick for the title", async () => {
      window.localStorage.setItem(
        AUDIO_LANGUAGE_STORAGE_KEY,
        JSON.stringify({ 'movie:rrr': 'te' }),
      )
      expect(
        await startingLanguage(
          { movie: RRR, originalLanguage: 'te', mainAudioLanguage: 'hi' },
          [hindi, telugu],
        ),
      ).toBe('te')
    })

    it('changes nothing when the file has no track in it', async () => {
      expect(
        await startingLanguage(
          { movie: RRR, originalLanguage: 'te', mainAudioLanguage: 'hi' },
          [english, telugu],
        ),
      ).toBe('te')
    })

    it('changes nothing when nobody has chosen one', async () => {
      expect(
        await startingLanguage({ movie: RRR, originalLanguage: 'te' }, [
          english,
          telugu,
          hindi,
        ]),
      ).toBe('te')
    })
  })

  it('does not carry an audio switch over to another title', async () => {
    window.localStorage.setItem(
      AUDIO_LANGUAGE_STORAGE_KEY,
      JSON.stringify({ 'movie:other': 'en' }),
    )
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        movie: makeMovie({ id: 'm1', title: 'Spirited Away' }),
        originalLanguage: 'ja',
      }),
    )

    await findVideo()
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1))
    const hls = FakeHls.instances[0]!
    act(() => {
      hls.audioTracks = [
        { id: 0, name: 'English', lang: 'en', default: true },
        { id: 1, name: 'Japanese', lang: 'ja', default: false },
      ]
      hls.audioTrack = 0
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })

    expect(hls.audioTrack).toBe(1)
  })

  it('falls back to the first track when no saved language, English, or default track matches', async () => {
    window.localStorage.setItem(AUDIO_LANGUAGE_STORAGE_KEY, 'de')
    renderPlayer(() =>
      playbackResponse({
        sources: [hlsSource()],
        audioTracks: [
          create(AudioTrackSchema, {
            id: 'a-fr',
            streamIndex: 1,
            language: 'fr',
            label: '',
            codec: 'aac',
            channels: 2,
            isDefault: false,
          }),
          create(AudioTrackSchema, {
            id: 'a-es',
            streamIndex: 2,
            language: 'es',
            label: '',
            codec: 'aac',
            channels: 2,
            isDefault: false,
          }),
        ],
      }),
    )

    await findVideo()
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1))
    const hls = FakeHls.instances[0]!
    act(() => {
      hls.audioTracks = [
        { id: 0, name: 'fr', lang: 'fr', default: false },
        { id: 1, name: 'es', lang: 'es', default: false },
      ]
      hls.audioTrack = 1
      hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
        audioTracks: hls.audioTracks,
      })
    })

    expect(hls.audioTrack).toBe(0)
  })

  describe('Safari AirPlay', () => {
    const masterUrl = 'http://localhost:8080/v1/objects/o1/master.m3u8'

    function playSafari() {
      vi.stubGlobal('ManagedMediaSource', class {})
      vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
        (type) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''),
      )
    }

    function renderHlsTitle() {
      return renderPlayer(() =>
        playbackResponse({
          sources: [hlsSource(masterUrl)],
          movie: makeMovie({ id: 'm-air', title: 'Perfect Blue' }),
        }),
      )
    }

    function stubAirPlay(isWireless: () => boolean) {
      Object.defineProperty(
        HTMLMediaElement.prototype,
        'webkitShowPlaybackTargetPicker',
        { configurable: true, value: vi.fn() },
      )
      Object.defineProperty(
        HTMLMediaElement.prototype,
        'webkitCurrentPlaybackTargetIsWireless',
        { configurable: true, get: isWireless },
      )
    }

    // Safari's own list of the playlist's audio tracks, empty until a test adds some.
    function stubNativeAudioTracks() {
      type Track = { label: string; language: string; enabled: boolean }
      const tracks: Track[] = []
      const list = Object.assign(new EventTarget(), { length: 0 })
      Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', {
        configurable: true,
        get: () => list,
      })
      return {
        add: (track: Track) => {
          Object.assign(list, { [tracks.length]: track })
          list.length = tracks.push(track)
          list.dispatchEvent(new Event('addtrack'))
        },
        enabled: () =>
          tracks.filter((track) => track.enabled).map((track) => track.label),
      }
    }

    afterEach(() => {
      vi.unstubAllGlobals()
      Reflect.deleteProperty(HTMLMediaElement.prototype, 'audioTracks')
      Reflect.deleteProperty(
        HTMLMediaElement.prototype,
        'webkitShowPlaybackTargetPicker',
      )
      Reflect.deleteProperty(
        HTMLMediaElement.prototype,
        'webkitCurrentPlaybackTargetIsWireless',
      )
    })

    it('prefers ManagedMediaSource and offers the master as a native alternative source', async () => {
      playSafari()
      const { router } = renderHlsTitle()

      const video = await findVideo()
      const hls = FakeHls.instances[0]!
      expect(hls.config.preferManagedMediaSource).toBe(true)
      expect(hls.attachedVideo).toBe(video)
      expect(video).not.toHaveAttribute('src')
      const source = video.querySelector('source')!
      expect(source.getAttribute('src')).toBe(masterUrl)
      expect(source).toHaveAttribute('type', 'application/vnd.apple.mpegurl')
      expect(video.disableRemotePlayback).toBe(false)

      await router.navigate({ to: '/' })
      expect(hls.destroyed).toBe(true)
      expect(video.querySelector('source')).toBeNull()
    })

    it('offers AirPlay the playlist the server signed for an Apple TV', async () => {
      playSafari()
      const airplayUrl = `${masterUrl}?player=apple-tv`
      renderPlayer(() =>
        playbackResponse({
          sources: [hlsSource(masterUrl)],
          airplaySource: hlsSource(airplayUrl),
          movie: makeMovie({ id: 'm-air-tv', title: 'Perfect Blue' }),
        }),
      )

      const video = await findVideo()
      expect(FakeHls.instances[0]!.loadedUrl).toBe(masterUrl)
      expect(video.querySelector('source')!.getAttribute('src')).toBe(
        airplayUrl,
      )
    })

    it('adds no alternative source where hls.js is the only way to play, even if the browser reports maybe for HLS', async () => {
      vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
        (type) => (type === 'application/vnd.apple.mpegurl' ? 'maybe' : ''),
      )
      renderHlsTitle()

      const video = await findVideo()
      expect(FakeHls.instances[0]!.config.preferManagedMediaSource).toBe(false)
      expect(video.querySelector('source')).toBeNull()
    })

    it('adds no alternative source where the browser cannot play HLS itself', async () => {
      vi.stubGlobal('ManagedMediaSource', class {})
      renderHlsTitle()

      const video = await findVideo()
      expect(FakeHls.instances[0]!.config.preferManagedMediaSource).toBe(false)
      expect(video.querySelector('source')).toBeNull()
    })

    it('plays natively and skips hls.js where MSE is missing', async () => {
      FakeHls.supported = false
      vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
        (type) => (type === 'application/vnd.apple.mpegurl' ? 'probably' : ''),
      )
      renderHlsTitle()

      const video = await findVideo()
      await waitFor(() => expect(video).toHaveAttribute('src', masterUrl))
      expect(FakeHls.instances).toHaveLength(0)
      expect(video.querySelector('source')).toBeNull()
    })

    it('starts over with a fresh hls.js when AirPlay ends after hls.js detached', async () => {
      playSafari()
      let wireless = false
      stubAirPlay(() => wireless)
      renderHlsTitle()

      const video = await findVideo()
      const hls = FakeHls.instances[0]!
      const changed = () =>
        act(() => {
          video.dispatchEvent(
            new Event('webkitcurrentplaybacktargetiswirelesschanged'),
          )
        })

      wireless = true
      changed()
      // hls.js detaches itself once Safari moves to the alternative source.
      hls.media = null
      wireless = false
      changed()

      await waitFor(() => expect(FakeHls.instances).toHaveLength(2))
      expect(hls.destroyed).toBe(true)
      const next = FakeHls.instances[1]!
      expect(next.loadedUrl).toBe(masterUrl)
      expect(next.attachedVideo).not.toBe(video)
      expect(next.attachedVideo?.querySelector('source')).toHaveAttribute(
        'src',
        masterUrl,
      )
    })

    it('tells the Apple TV which audio plays, and follows a switch in the menu', async () => {
      playSafari()
      stubAirPlay(() => true)
      const list = stubNativeAudioTracks()
      renderPlayer(() =>
        playbackResponse({
          sources: [hlsSource(masterUrl)],
          movie: makeMovie({ id: 'm-air', title: 'Perfect Blue' }),
          originalLanguage: 'ja',
        }),
      )
      const video = await findVideo()
      loadVideo(video)
      const hls = FakeHls.instances[0]!
      act(() => {
        hls.audioTracks = twoAudioTracks
        hls.emit(Hls.Events.AUDIO_TRACKS_UPDATED, {
          audioTracks: hls.audioTracks,
        })
      })
      expect(hls.audioTrack).toBe(1)

      // The Apple TV reads the playlist and starts on its default track.
      act(() => {
        list.add({ label: 'English', language: 'en', enabled: true })
        list.add({ label: 'Japanese', language: 'ja', enabled: false })
      })
      expect(list.enabled()).toEqual(['Japanese'])

      fireEvent.click(
        await screen.findByRole('button', { name: 'Audio track' }),
      )
      fireEvent.click(
        await screen.findByRole('menuitemradio', { name: 'English' }),
      )
      expect(list.enabled()).toEqual(['English'])
    })

    it('keeps the stream when AirPlay ends and hls.js is still attached', async () => {
      playSafari()
      let wireless = true
      stubAirPlay(() => wireless)
      renderHlsTitle()

      const video = await findVideo()
      const changed = () =>
        act(() => {
          video.dispatchEvent(
            new Event('webkitcurrentplaybacktargetiswirelesschanged'),
          )
        })
      changed()
      wireless = false
      changed()

      expect(FakeHls.instances).toHaveLength(1)
      expect(FakeHls.instances[0]!.destroyed).toBe(false)
    })
  })
})
