import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  AudioTrackSchema,
  EpisodeSchema,
  QualityTier,
  type GetPlaybackRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import {
  AUDIO_LANGUAGE_STORAGE_KEY,
  QUALITY_CAP_STORAGE_KEY,
  SUBTITLE_PREF_STORAGE_KEY,
} from '#/components/player/constants'
import { cinemaConfig } from '#/config'
import {
  isForTv,
  openPlayerWithCast,
  TV_4K,
  TV_LINK,
} from '#test/support/cast-player'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
import { fakeCastSender, type FakeTrack } from '#test/support/fake-cast-sender'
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

const UHD = QualityTier.QUALITY_TIER_4K
const FHD = QualityTier.QUALITY_TIER_1080P
const HD = QualityTier.QUALITY_TIER_720P

const dune = makeMovie({ id: 'm1', title: 'Dune' })
const andor = makeSeries({ id: 's1', title: 'Andor' })

// The tracks a TV lists, named as the playlist names them.
const ENGLISH: FakeTrack = {
  trackId: 1,
  type: 'AUDIO',
  name: 'English (5.1)',
  language: 'en',
}
const FRENCH: FakeTrack = {
  trackId: 2,
  type: 'AUDIO',
  name: 'French',
  language: 'fr',
}
const ENGLISH_SUBS: FakeTrack = {
  trackId: 3,
  type: 'TEXT',
  name: 'English',
  language: 'en',
}
const FORCED_SUBS: FakeTrack = {
  trackId: 4,
  type: 'TEXT',
  name: 'English (Forced)',
  language: 'en',
  roles: ['forced_subtitle'],
}
const SPANISH_SUBS: FakeTrack = {
  trackId: 5,
  type: 'TEXT',
  name: 'Spanish',
  language: 'es',
}
const ALL_TRACKS = [ENGLISH, FRENCH, ENGLISH_SUBS, FORCED_SUBS, SPANISH_SUBS]

function capOf(req: GetPlaybackRequest): QualityTier | undefined {
  return req.capabilities?.maxQuality
}

// A movie in three qualities whose file has English and French audio.
function moviePlayback(req: GetPlaybackRequest) {
  return playbackResponse({
    movie: dune,
    url: isForTv(req) ? `${TV_LINK}&cap=${capOf(req)}` : undefined,
    qualityTiers: [UHD, FHD, HD],
    originalLanguage: 'en',
    audioTracks: [
      create(AudioTrackSchema, {
        streamIndex: 1,
        language: 'en',
        label: 'English',
        channels: 6,
        isDefault: true,
      }),
      create(AudioTrackSchema, {
        streamIndex: 2,
        language: 'fr',
        label: 'French',
        channels: 2,
      }),
    ],
  })
}

function episodePlayback(req: GetPlaybackRequest) {
  return playbackResponse({
    series: andor,
    episode: create(EpisodeSchema, { id: 'e2', title: 'Two' }),
    nextEpisode: create(EpisodeSchema, { id: 'e3', title: 'Three' }),
    url: isForTv(req) ? TV_LINK : undefined,
    qualityTiers: [FHD, HD],
  })
}

// The page keeps one Cast connection for its whole life, so the tests share one stand-in for
// Google's library and each leaves it with no TV connected.
const sender = fakeCastSender()

// Opens a title, plays to a position and moves it to a TV that lists these tracks.
async function cast(
  tracks: FakeTrack[] = ALL_TRACKS,
  getPlayback: (req: GetPlaybackRequest) => unknown = moviePlayback,
  path = '/watch/movie/m1',
  abilities = TV_4K,
) {
  const opened = await openPlayerWithCast(sender, getPlayback, path)
  loadVideo(opened.video)
  playTo(opened.video, 754)
  sender.tvLists(tracks)
  const tv = sender.pickTv('Living Room TV')
  tv.receive({ type: 'abilities', abilities })
  await screen.findByText('Playing on Living Room TV')
  return { ...opened, tv }
}

function tvRequests(getPlayback: {
  mock: { calls: Array<[GetPlaybackRequest]> }
}) {
  return getPlayback.mock.calls.map(([req]) => req).filter(isForTv)
}

async function openSubtitles() {
  fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
  await screen.findByRole('option', { name: 'Off' })
}

async function pickSubtitles(name: string) {
  await openSubtitles()
  fireEvent.click(screen.getByRole('option', { name }))
}

async function openAudio() {
  fireEvent.click(screen.getByRole('button', { name: 'Audio track' }))
  await screen.findByRole('menu')
}

async function openQuality() {
  fireEvent.click(screen.getByRole('button', { name: 'Quality' }))
  await screen.findByRole('menu')
}

async function pickQuality(name: string) {
  await openQuality()
  fireEvent.click(screen.getByRole('menuitemradio', { name }))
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

function rememberedAudio() {
  return JSON.parse(
    window.localStorage.getItem(AUDIO_LANGUAGE_STORAGE_KEY) ?? '{}',
  )
}

function startingTracks(load: { media: { customData?: unknown } }) {
  return (load.media.customData as { tracks: unknown }).tracks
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
  window.localStorage.clear()
  stubMediaPlayback()
})

afterEach(() => {
  sender.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('the audio menu while casting', () => {
  it("lists the TV's audio tracks by the playlist's names and marks the one playing", async () => {
    await cast()

    await openAudio()

    expect(
      screen.getAllByRole('menuitemradio').map((item) => item.textContent),
    ).toEqual(['English (5.1)', 'French'])
    expect(
      screen.getByRole('menuitemradio', { name: 'English (5.1)' }),
    ).toHaveAttribute('aria-checked', 'true')
  })

  it('switches the audio on the TV and remembers the language for the title', async () => {
    await cast()
    act(() => sender.tvActivates([ENGLISH.trackId, ENGLISH_SUBS.trackId]))

    await openAudio()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'French' }))

    // The subtitles that were on stay on.
    expect(sender.trackEdits).toEqual([[ENGLISH_SUBS.trackId, FRENCH.trackId]])
    expect(rememberedAudio()).toEqual({ 'movie:m1': 'fr' })
    await openAudio()
    expect(
      screen.getByRole('menuitemradio', { name: 'French' }),
    ).toHaveAttribute('aria-checked', 'true')
  })

  it('follows an audio change the TV reports on its own', async () => {
    await cast()

    act(() => sender.tvActivates([FRENCH.trackId]))

    await openAudio()
    expect(
      screen.getByRole('menuitemradio', { name: 'French' }),
    ).toHaveAttribute('aria-checked', 'true')
  })

  it('has no audio menu when the TV lists one track of the two the file has', async () => {
    await cast([ENGLISH, ENGLISH_SUBS])

    expect(screen.queryByRole('button', { name: 'Audio track' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Subtitles' })).toBeEnabled()
  })
})

describe('the subtitle menu while casting', () => {
  it("lists the TV's subtitle tracks by the playlist's names, with Off chosen", async () => {
    await cast()

    await openSubtitles()
    fireEvent.click(screen.getByRole('option', { name: /Show more/ }))

    expect(
      screen.getAllByRole('option').map((item) => item.textContent),
    ).toEqual(['Off', 'English', 'English (Forced)', 'Spanish'])
    expect(screen.getByRole('option', { name: 'Off' })).toHaveAttribute(
      'data-checked',
      'true',
    )
  })

  it('turns subtitles on on the TV and remembers the choice', async () => {
    await cast()

    await pickSubtitles('English')

    expect(sender.trackEdits).toEqual([[ENGLISH.trackId, ENGLISH_SUBS.trackId]])
    expect(rememberedSubtitles()).toMatchObject({
      enabled: true,
      language: 'en',
    })
    await openSubtitles()
    expect(screen.getByRole('option', { name: 'English' })).toHaveAttribute(
      'data-checked',
      'true',
    )
  })

  it('turns subtitles off on the TV and remembers that', async () => {
    rememberSubtitles(true, 'en')
    await cast()
    act(() => sender.tvActivates([ENGLISH.trackId, ENGLISH_SUBS.trackId]))

    await pickSubtitles('Off')

    expect(sender.trackEdits).toEqual([[ENGLISH.trackId]])
    expect(rememberedSubtitles()).toMatchObject({ enabled: false })
  })

  it('shows a forced track without turning subtitles on for later titles', async () => {
    await cast()

    await pickSubtitles('English (Forced)')

    expect(sender.trackEdits).toEqual([[ENGLISH.trackId, FORCED_SUBS.trackId]])
    expect(rememberedSubtitles()).toMatchObject({ enabled: false })
  })

  it('toggles subtitles on the TV with the C key, in the remembered language', async () => {
    rememberSubtitles(false, 'es')
    await cast()

    fireEvent.keyDown(window, { key: 'c' })
    expect(sender.trackEdits).toEqual([[ENGLISH.trackId, SPANISH_SUBS.trackId]])

    fireEvent.keyDown(window, { key: 'c' })
    expect(sender.trackEdits[1]).toEqual([ENGLISH.trackId])
  })

  it('brings back the very track that showed when the C key turns subtitles on again', async () => {
    const sdh: FakeTrack = {
      trackId: 6,
      type: 'TEXT',
      name: 'English (SDH)',
      language: 'en',
    }
    await cast([...ALL_TRACKS, sdh])
    act(() => sender.tvActivates([ENGLISH.trackId, sdh.trackId]))

    fireEvent.keyDown(window, { key: 'c' })
    fireEvent.keyDown(window, { key: 'c' })

    expect(sender.trackEdits).toEqual([
      [ENGLISH.trackId],
      [ENGLISH.trackId, sdh.trackId],
    ])
  })

  it('turns full subtitles on with the C key while only a forced track shows', async () => {
    rememberSubtitles(false, 'en')
    await cast()
    act(() => sender.tvActivates([ENGLISH.trackId, FORCED_SUBS.trackId]))

    fireEvent.keyDown(window, { key: 'c' })

    expect(sender.trackEdits).toEqual([[ENGLISH.trackId, ENGLISH_SUBS.trackId]])
    expect(rememberedSubtitles()).toMatchObject({ enabled: true })
  })

  it('has no subtitle menu or shortcut when the TV lists no subtitles', async () => {
    await cast([ENGLISH, FRENCH])

    fireEvent.keyDown(window, { key: 'c' })

    expect(screen.queryByRole('button', { name: 'Subtitles' })).toBeNull()
    expect(sender.trackEdits).toEqual([])
  })

  it('has neither menu before the TV has listed any track', async () => {
    await cast([])

    expect(screen.queryByRole('button', { name: 'Subtitles' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Audio track' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Quality' })).toBeEnabled()
  })
})

describe('the audio and subtitles a cast starts with', () => {
  it("asks for the title's own language and no subtitles when nothing is remembered", async () => {
    const { tv } = await cast()

    expect(startingTracks(tv.loads[0]!)).toEqual({
      audio: { language: 'en' },
      text: null,
    })
  })

  it('asks for the remembered audio language and subtitles in the first load', async () => {
    window.localStorage.setItem(
      AUDIO_LANGUAGE_STORAGE_KEY,
      JSON.stringify({ 'movie:m1': 'fr' }),
    )
    const { tv } = await cast()

    // French audio is foreign audio, which shows English subtitles until the viewer says no.
    expect(startingTracks(tv.loads[0]!)).toEqual({
      audio: { language: 'fr' },
      text: { language: 'en' },
    })
  })

  it("asks for the title's main audio before its original language", async () => {
    const { tv } = await cast(ALL_TRACKS, (req) => ({
      ...moviePlayback(req),
      mainAudioLanguage: 'fr',
    }))

    expect(startingTracks(tv.loads[0]!)).toMatchObject({
      audio: { language: 'fr' },
    })
  })

  it("asks for subtitles by the canonical tag when a file's raw one was remembered", async () => {
    rememberSubtitles(true, 'spa')
    const { tv } = await cast()

    expect(startingTracks(tv.loads[0]!)).toMatchObject({
      text: { language: 'es' },
    })
  })

  it('asks for subtitles in the remembered language when they are on', async () => {
    rememberSubtitles(true, 'es')
    const { tv } = await cast()

    expect(startingTracks(tv.loads[0]!)).toEqual({
      audio: { language: 'en' },
      text: { language: 'es' },
    })
  })
})

describe('the quality menu while casting', () => {
  it("lists the title's qualities with Auto chosen, having asked the server for the TV's largest picture", async () => {
    const { getPlayback } = await cast()

    expect(capOf(tvRequests(getPlayback)[0]!)).toBe(UHD)
    await openQuality()
    expect(
      screen.getAllByRole('menuitemradio').map((item) => item.textContent),
    ).toEqual(['Auto', '4K', '1080p', '720p'])
    expect(screen.getByRole('menuitemradio', { name: 'Auto' })).toBeChecked()
  })

  it('leaves out qualities above what the TV shows', async () => {
    await cast(ALL_TRACKS, moviePlayback, '/watch/movie/m1', {
      ...TV_4K,
      maxWidth: 1920,
      maxHeight: 1080,
    })

    await openQuality()

    expect(
      screen.getAllByRole('menuitemradio').map((item) => item.textContent),
    ).toEqual(['Auto', '1080p', '720p'])
  })

  it('loads the title again where the TV is, with the new cap and the same audio and subtitles', async () => {
    const { tv, getPlayback } = await cast()
    act(() => {
      sender.tvActivates([FRENCH.trackId, SPANISH_SUBS.trackId])
      sender.tvAt(1800)
    })

    await pickQuality('720p')

    await waitFor(() => expect(tv.loads).toHaveLength(2))
    expect(capOf(tvRequests(getPlayback)[1]!)).toBe(HD)
    expect(tv.loads[1]).toMatchObject({
      media: {
        contentId: `${TV_LINK}&cap=${HD}`,
        customData: {
          key: 'movieId:m1',
          tracks: {
            audio: { language: 'fr', name: 'French' },
            text: { language: 'es', name: 'Spanish' },
          },
        },
      },
      currentTime: 1800,
      autoplay: true,
    })
    await waitFor(() =>
      expect(window.localStorage.getItem(QUALITY_CAP_STORAGE_KEY)).toBe(
        String(HD),
      ),
    )
    await openQuality()
    expect(screen.getByRole('menuitemradio', { name: '720p' })).toBeChecked()
  })

  it('keeps a paused TV paused and its subtitles off', async () => {
    const { tv } = await cast()
    act(() => sender.tvAt(1800, true))

    await pickQuality('1080p')

    await waitFor(() => expect(tv.loads).toHaveLength(2))
    expect(tv.loads[1]).toMatchObject({ currentTime: 1800, autoplay: false })
    expect(startingTracks(tv.loads[1]!)).toEqual({
      audio: { language: 'en', name: 'English (5.1)' },
      text: null,
    })
    expect(sender.tvPaused()).toBe(true)
  })

  it('saves no position and starts no next episode while the TV loads again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { tv, reports, router } = await cast(
      ALL_TRACKS,
      episodePlayback,
      '/watch/episode/e2',
    )
    act(() => sender.tvAt(1800))
    const finishLoad = tv.holdLoad()

    await pickQuality('720p')
    await waitFor(() => expect(tv.loads).toHaveLength(2))
    // The TV has dropped the title and not yet loaded it again.
    await act(() => vi.advanceTimersByTimeAsync(60_000))

    expect(screen.getByText('Playing on Living Room TV')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Quality' })).toBeDisabled()
    expect(router.state.location.pathname).toBe('/watch/episode/e2')
    expect(reports.every((report) => report.positionMs === 1_800_000n)).toBe(
      true,
    )

    await act(async () => finishLoad())

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Quality' })).toBeEnabled(),
    )
    expect(tv.loads).toHaveLength(2)
    expect(screen.getByRole('slider', { name: 'Seek' })).toHaveAttribute(
      'aria-valuenow',
      '1800',
    )
  })

  it('says so and keeps the cap when the server has no link for the new one', async () => {
    const { tv } = await cast(ALL_TRACKS, (req) => {
      if (isForTv(req) && capOf(req) === HD) {
        throw new ConnectError('down', Code.Unavailable)
      }
      return moviePlayback(req)
    })

    await pickQuality('720p')

    expect(
      await screen.findByText("Couldn't change the quality"),
    ).toBeInTheDocument()
    expect(tv.loads).toHaveLength(1)
    expect(window.localStorage.getItem(QUALITY_CAP_STORAGE_KEY)).toBeNull()
    await openQuality()
    expect(screen.getByRole('menuitemradio', { name: 'Auto' })).toBeChecked()
  })

  it('puts the title back as it was when the TV drops it and then refuses the new quality', async () => {
    const { tv, getPlayback } = await cast()
    act(() => {
      sender.tvActivates([FRENCH.trackId])
      sender.tvAt(1800)
    })
    tv.failNextLoad()

    await pickQuality('720p')

    expect(
      await screen.findByText("Couldn't change the quality"),
    ).toBeInTheDocument()
    await waitFor(() => expect(tv.loads).toHaveLength(3))
    expect(tvRequests(getPlayback).map(capOf)).toEqual([UHD, HD, UHD])
    expect(tv.loads[2]).toMatchObject({
      media: {
        customData: {
          tracks: { audio: { language: 'fr', name: 'French' }, text: null },
        },
      },
      currentTime: 1800,
    })
    expect(window.localStorage.getItem(QUALITY_CAP_STORAGE_KEY)).toBeNull()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Quality' })).toBeEnabled(),
    )
    await openQuality()
    expect(screen.getByRole('menuitemradio', { name: 'Auto' })).toBeChecked()
  })

  it('leaves another title alone that reached the TV while the old quality was on its way back', async () => {
    let releaseOldCap = () => {}
    const heldOldCap = new Promise<void>((resolve) => {
      releaseOldCap = resolve
    })
    let tvAsks = 0
    const { tv } = await cast(ALL_TRACKS, async (req) => {
      if (isForTv(req)) {
        tvAsks += 1
        // The third request is the one that puts the title back.
        if (tvAsks === 3) await heldOldCap
      }
      return moviePlayback(req)
    })
    tv.failNextLoad()

    await pickQuality('720p')
    await waitFor(() => expect(tvAsks).toBe(3))
    act(() => sender.tvLoadsAnother('movieId:m2'))
    releaseOldCap()
    await screen.findByText("Couldn't change the quality")
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(tv.loads).toHaveLength(2)
  })

  it('does nothing for a click on the quality already chosen', async () => {
    const { tv, getPlayback } = await cast()

    await pickQuality('Auto')

    expect(tvRequests(getPlayback)).toHaveLength(1)
    expect(tv.loads).toHaveLength(1)
  })

  it("plays the browser's video up to the new cap once the cast stops", async () => {
    const { tv, getPlayback } = await cast()
    await pickQuality('720p')
    await waitFor(() => expect(tv.loads).toHaveLength(2))
    await waitFor(() =>
      expect(window.localStorage.getItem(QUALITY_CAP_STORAGE_KEY)).toBe(
        String(HD),
      ),
    )
    const before = getPlayback.mock.calls.length

    act(() => sender.stop())

    await findNativeVideo()
    await waitFor(() =>
      expect(getPlayback.mock.calls.length).toBeGreaterThan(before),
    )
    const last = getPlayback.mock.calls.at(-1)![0]
    expect(isForTv(last)).toBe(false)
    expect(capOf(last)).toBe(HD)
  })
})
