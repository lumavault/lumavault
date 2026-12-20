import { create } from '@bufbuild/protobuf'
import { EpisodeSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import {
  SUBTITLE_PREF_STORAGE_KEY,
  TOUCH_ONLY_QUERY,
} from '#/components/player/constants'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
import {
  findNativeVideo,
  makeSubtitleTrack,
  playbackResponse,
  renderPlayer,
} from '#test/support/render-player'
import {
  failVideo,
  loadVideo,
  playTo,
  setPlaying,
  stubMediaPlayback,
} from '#test/support/video'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

const SAMPLE_EN_VTT = [
  'WEBVTT',
  '',
  '00:00:01.000 --> 00:00:05.000',
  '<i>Hello</i> &amp; <b>welcome</b>',
  '',
  '00:00:03.000 --> 00:00:07.000',
  '<v Guard>Overlapping cue</v>',
  '',
  '00:00:10.000 --> 00:00:15.000',
  '<script>window.__xss=1</script><img src="x" onerror="window.__xss=2">Safe text',
].join('\n')

const SAMPLE_FR_VTT = [
  'WEBVTT',
  '',
  '00:00:01.000 --> 00:00:06.000',
  'Bonjour tout le monde',
].join('\n')

const SAMPLE_FORCED_VTT = [
  'WEBVTT',
  '',
  '00:00:01.000 --> 00:00:06.000',
  'Foreign sign translation',
].join('\n')

function mockVttFetch(
  responses: Record<string, string | (() => Response)>,
): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input.toString()
    const entry = responses[url]
    if (typeof entry === 'function') {
      return entry()
    }
    if (typeof entry === 'string') {
      return new Response(entry, {
        status: 200,
        headers: { 'content-type': 'text/vtt' },
      })
    }
    return new Response('not found', { status: 404 })
  })
}

function setBrowserLanguage(language: string) {
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue(language)
}

beforeEach(() => {
  stubMediaPlayback()
  setBrowserLanguage('en-US')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Player subtitles on desktop', () => {
  it('hides the subtitles button when a title has no tracks', async () => {
    renderPlayer(() =>
      playbackResponse({ movie: makeMovie({ id: 'm1', title: 'Dune' }) }),
    )
    const video = await findNativeVideo()
    loadVideo(video)

    expect(screen.queryByRole('button', { name: 'Subtitles' })).toBeNull()
    fireEvent.keyDown(window, { key: 'c' })
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
  })

  it('lists tracks with fallback names, fetches WebVTT, renders overlapping cues safely, and tracks seeks', async () => {
    const en = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      label: '',
      isDefault: true,
      url: 'http://gw/sub/en.vtt',
    })
    const enSdh = makeSubtitleTrack({
      id: 'en-sdh',
      language: 'en',
      label: 'English (SDH)',
      url: 'http://gw/sub/en-sdh.vtt',
    })
    const frForced = makeSubtitleTrack({
      id: 'fr-forced',
      language: 'fr',
      label: '',
      isForced: true,
      url: 'http://gw/sub/fr-forced.vtt',
    })
    const fetchSpy = mockVttFetch({
      [en.url]: SAMPLE_EN_VTT,
      [enSdh.url]: 'WEBVTT\n\n00:00:01.000 --> 00:00:05.000\n[door creaks]',
    })

    renderPlayer(() => playbackResponse({ subtitles: [en, enSdh, frForced] }))
    const video = await findNativeVideo()
    loadVideo(video)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    expect(
      await screen.findByRole('option', { name: 'Off' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'English' })).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'English (CC)' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'French (Forced)' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'Show more (1)' }))
    expect(
      await screen.findByRole('option', { name: 'French (Forced)' }),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('option', { name: 'English' }))
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(en.url, expect.anything()),
    )

    playTo(video, 2)
    const overlay = await screen.findByTestId('subtitle-overlay')
    expect(overlay.querySelector('i')).toHaveTextContent('Hello')
    expect(overlay.querySelector('b')).toHaveTextContent('welcome')
    expect(overlay).toHaveTextContent('Hello & welcome')

    // Overlapping cues render together in document order.
    playTo(video, 4)
    expect(overlay.querySelectorAll('p')).toHaveLength(2)
    expect(overlay).toHaveTextContent('Hello & welcome')
    expect(overlay).toHaveTextContent('Overlapping cue')

    // Seeking to a cue with untrusted HTML never injects script or img elements.
    playTo(video, 12)
    expect(overlay.querySelector('script')).toBeNull()
    expect(overlay.querySelector('img')).toBeNull()
    expect(overlay).toHaveTextContent('Safe text')

    // Seeking past all cues clears the overlay; switching to another track with the same language uses track ID.
    playTo(video, 30)
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    fireEvent.click(await screen.findByRole('option', { name: 'English (CC)' }))
    playTo(video, 2)
    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      '[door creaks]',
    )
  })

  it('qualifies shorthand track labels with their language name and numbers duplicate labels', async () => {
    const en1 = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      label: '',
      isDefault: true,
      url: 'http://gw/sub/en-1.vtt',
    })
    const en2 = makeSubtitleTrack({
      id: 'en-2',
      language: 'en',
      label: '',
      url: 'http://gw/sub/en-2.vtt',
    })
    const enSdh = makeSubtitleTrack({
      id: 'en-sdh',
      language: 'en',
      label: 'SDH',
      url: 'http://gw/sub/en-sdh.vtt',
    })
    const frEu = makeSubtitleTrack({
      id: 'fr-eu',
      language: 'fr',
      label: 'European',
      url: 'http://gw/sub/fr-eu.vtt',
    })
    const frEuForced = makeSubtitleTrack({
      id: 'fr-eu-forced',
      language: 'fr',
      label: 'European (Forced)',
      isForced: true,
      url: 'http://gw/sub/fr-eu-forced.vtt',
    })
    const ptBr = makeSubtitleTrack({
      id: 'pt-br',
      language: 'pt-BR',
      label: 'Portuguese (Brazil)',
      url: 'http://gw/sub/pt-br.vtt',
    })
    const trForced = makeSubtitleTrack({
      id: 'tr-forced',
      language: 'tr',
      label: 'Forced',
      isForced: true,
      url: 'http://gw/sub/tr-forced.vtt',
    })

    renderPlayer(() =>
      playbackResponse({
        subtitles: [en1, en2, enSdh, frEu, frEuForced, ptBr, trForced],
      }),
    )
    const video = await findNativeVideo()
    loadVideo(video)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    expect(
      await screen.findByRole('option', { name: 'English (1)' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'English (2)' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'English (CC)' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: 'Show more (4)' }))
    expect(
      await screen.findByRole('option', { name: 'French (European)' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'French (European, Forced)' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'Portuguese (Brazil)' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: 'Turkish (Forced)' }),
    ).toBeInTheDocument()
  })

  it('lists English first, pins the active track, and searches every track after Show more', async () => {
    const en = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/en.vtt',
    })
    const fr = makeSubtitleTrack({
      id: 'fr-1',
      language: 'fr',
      url: 'http://gw/sub/fr.vtt',
    })
    const de = makeSubtitleTrack({
      id: 'de-1',
      language: 'de',
      url: 'http://gw/sub/de.vtt',
    })
    const es = makeSubtitleTrack({
      id: 'es-1',
      language: 'es',
      url: 'http://gw/sub/es.vtt',
    })
    mockVttFetch({ [fr.url]: SAMPLE_FR_VTT })
    window.localStorage.setItem(
      SUBTITLE_PREF_STORAGE_KEY,
      JSON.stringify({ enabled: true, language: 'fr' }),
    )

    renderPlayer(() => playbackResponse({ subtitles: [en, fr, de, es] }))
    const video = await findNativeVideo()
    loadVideo(video)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    expect(
      await screen.findByRole('option', { name: 'English' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'French' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'German' })).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()

    fireEvent.click(screen.getByRole('option', { name: 'Show more (2)' }))
    const search = await screen.findByRole('combobox')
    expect(screen.getByRole('option', { name: 'German' })).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'span' } })
    await waitFor(() =>
      expect(screen.queryByRole('option', { name: 'German' })).toBeNull(),
    )
    fireEvent.click(screen.getByRole('option', { name: 'Spanish' }))
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())

    // Reopening starts from the short list again, now pinning Spanish instead of French.
    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    expect(
      await screen.findByRole('option', { name: 'Spanish' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'French' })).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('opens straight to the searchable list when no English tracks exist', async () => {
    const fr = makeSubtitleTrack({
      id: 'fr-1',
      language: 'fr',
      url: 'http://gw/sub/fr.vtt',
    })
    const de = makeSubtitleTrack({
      id: 'de-1',
      language: 'de',
      url: 'http://gw/sub/de.vtt',
    })

    renderPlayer(() => playbackResponse({ subtitles: [fr, de] }))
    const video = await findNativeVideo()
    loadVideo(video)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    expect(await screen.findByRole('combobox')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'French' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'German' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Show more/ })).toBeNull()
  })

  it('adjusts caption position as controls hide and show, and stays rendered in full screen', async () => {
    const en = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/en.vtt',
    })
    mockVttFetch({ [en.url]: SAMPLE_EN_VTT })
    window.localStorage.setItem(
      SUBTITLE_PREF_STORAGE_KEY,
      JSON.stringify({ enabled: true, language: 'en' }),
    )

    renderPlayer(() => playbackResponse({ subtitles: [en] }))
    const video = await findNativeVideo()
    loadVideo(video)
    setPlaying(video, true)
    playTo(video, 2)

    const overlay = await screen.findByTestId('subtitle-overlay')
    expect(overlay).toHaveAttribute('data-controls-visible', 'true')
    expect(overlay).toHaveClass('bottom-28')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const main = screen.getByRole('main')
    fireEvent.pointerMove(main)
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

  it('toggles regular subtitles with C and restores forced-track fallback when turned off', async () => {
    const en = makeSubtitleTrack({
      id: 'en-regular',
      language: 'en',
      label: 'English',
      isDefault: true,
      url: 'http://gw/sub/en.vtt',
    })
    const enForced = makeSubtitleTrack({
      id: 'en-forced',
      language: 'en',
      label: '',
      isForced: true,
      url: 'http://gw/sub/en-forced.vtt',
    })
    mockVttFetch({
      [en.url]: SAMPLE_EN_VTT,
      [enForced.url]: SAMPLE_FORCED_VTT,
    })

    renderPlayer(() => playbackResponse({ subtitles: [en, enForced] }))
    const video = await findNativeVideo()
    loadVideo(video)
    playTo(video, 2)

    // With regular subtitles off, forced track matching navigator.language (en-US -> en) activates automatically.
    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'Foreign sign translation',
    )

    // Pressing C turns regular subtitles on, selecting the default regular track.
    fireEvent.keyDown(window, { key: 'c' })
    await waitFor(() =>
      expect(screen.getByTestId('subtitle-overlay')).toHaveTextContent(
        'Hello & welcome',
      ),
    )

    // Pressing C again turns regular subtitles off and restores the forced track.
    fireEvent.keyDown(window, { key: 'C' })
    await waitFor(() =>
      expect(screen.getByTestId('subtitle-overlay')).toHaveTextContent(
        'Foreign sign translation',
      ),
    )

    // Selecting Off from the menu turns captions completely off.
    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Off' }))
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
  })

  it('persists subtitle language across link refreshes and next-episode switches using base subtags', async () => {
    const series = makeSeries({ id: 's1', title: 'Andor' })
    const ep1 = create(EpisodeSchema, {
      id: 'e1',
      seasonNumber: 1,
      episodeNumber: 1,
      title: 'Kassa',
    })
    const ep2 = create(EpisodeSchema, {
      id: 'e2',
      seasonNumber: 1,
      episodeNumber: 2,
      title: 'That Would Be Me',
    })
    const ep1FrStale = makeSubtitleTrack({
      id: 'e1-fr',
      language: 'fr-CA',
      label: 'French (Canada)',
      url: 'http://gw/e1/fr-stale.vtt',
    })
    const ep1FrFresh = makeSubtitleTrack({
      id: 'e1-fr',
      language: 'fr-CA',
      label: 'French (Canada)',
      url: 'http://gw/e1/fr-fresh.vtt',
    })
    const ep2En = makeSubtitleTrack({
      id: 'e2-en',
      language: 'en',
      isDefault: true,
      url: 'http://gw/e2/en.vtt',
    })
    const ep2Fr = makeSubtitleTrack({
      id: 'e2-fr',
      language: 'fr',
      url: 'http://gw/e2/fr.vtt',
    })
    mockVttFetch({
      [ep1FrStale.url]: SAMPLE_FR_VTT,
      [ep1FrFresh.url]:
        'WEBVTT\n\n00:00:01.000 --> 00:00:06.000\nBonjour encore',
      [ep2En.url]: SAMPLE_EN_VTT,
      [ep2Fr.url]: 'WEBVTT\n\n00:00:01.000 --> 00:00:06.000\nEpisode deux',
    })

    let ep1Calls = 0
    renderPlayer((req) => {
      if (req.target?.target.value === 'e2') {
        return playbackResponse({
          series,
          episode: ep2,
          subtitles: [ep2En, ep2Fr],
        })
      }
      ep1Calls += 1
      return ep1Calls === 1
        ? playbackResponse({
            url: 'http://gw/v/stale',
            expiresInMs: -1000,
            series,
            episode: ep1,
            nextEpisode: ep2,
            subtitles: [ep1FrStale],
          })
        : playbackResponse({
            url: 'http://gw/v/fresh',
            series,
            episode: ep1,
            nextEpisode: ep2,
            subtitles: [ep1FrFresh],
          })
    }, '/watch/episode/e1')

    const staleVideo = await findNativeVideo()
    loadVideo(staleVideo)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    fireEvent.click(
      await screen.findByRole('option', { name: 'French (Canada)' }),
    )
    playTo(staleVideo, 2)
    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'Bonjour tout le monde',
    )

    // Video link expiry refreshes both video and subtitle links while keeping the active track.
    failVideo(staleVideo, 2)
    const freshVideo = await waitFor(() => {
      const video = screen.getByRole('main').querySelector('video')
      expect(video).toHaveAttribute('src', 'http://gw/v/fresh')
      return video!
    })
    loadVideo(freshVideo)
    playTo(freshVideo, 2)
    await waitFor(() =>
      expect(screen.getByTestId('subtitle-overlay')).toHaveTextContent(
        'Bonjour encore',
      ),
    )

    // Navigating to the next episode matches fr-CA to fr by base language subtag.
    fireEvent.click(screen.getByRole('button', { name: 'Next episode' }))
    const ep2Video = await waitFor(() => {
      const video = screen.getByRole('main').querySelector('video')
      expect(video).toHaveAttribute(
        'src',
        'http://localhost:8080/v1/objects/o1/stream?token=a',
      )
      return video!
    })
    loadVideo(ep2Video)
    playTo(ep2Video, 2)
    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'Episode deux',
    )
  })

  it('refreshes subtitle links on 401 and retries once without remounting video', async () => {
    const stale = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/stale.vtt',
    })
    const fresh = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/fresh.vtt',
    })
    const fetchSpy = mockVttFetch({
      [stale.url]: () => new Response('expired', { status: 401 }),
      [fresh.url]: SAMPLE_EN_VTT,
    })

    let playbackCalls = 0
    const { getPlayback } = renderPlayer(() => {
      playbackCalls += 1
      return playbackCalls === 1
        ? playbackResponse({ url: 'http://gw/video/v1', subtitles: [stale] })
        : playbackResponse({ url: 'http://gw/video/v2', subtitles: [fresh] })
    })

    const initialVideo = await findNativeVideo()
    loadVideo(initialVideo)
    playTo(initialVideo, 2)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    fireEvent.click(await screen.findByRole('option', { name: 'English' }))

    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'Hello & welcome',
    )
    expect(getPlayback).toHaveBeenCalledTimes(2)
    expect(fetchSpy).toHaveBeenCalledTimes(2)

    // Video element is neither remounted nor switched to the new video URL.
    const currentVideo = screen.getByRole('main').querySelector('video')
    expect(currentVideo).toBe(initialVideo)
    expect(currentVideo).toHaveAttribute('src', 'http://gw/video/v1')
  })

  it('refreshes expired subtitle links on fetch failure without remounting video', async () => {
    const expired = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/expired.vtt',
      expiresInMs: -1000,
    })
    const fresh = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/fresh.vtt',
    })
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url === expired.url) {
          throw new TypeError('Failed to fetch')
        }
        return new Response(SAMPLE_EN_VTT, {
          status: 200,
          headers: { 'content-type': 'text/vtt' },
        })
      })

    let calls = 0
    const { getPlayback } = renderPlayer(() => {
      calls += 1
      return calls === 1
        ? playbackResponse({ url: 'http://gw/video/v1', subtitles: [expired] })
        : playbackResponse({ url: 'http://gw/video/v2', subtitles: [fresh] })
    })

    const initialVideo = await findNativeVideo()
    loadVideo(initialVideo)
    playTo(initialVideo, 2)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    fireEvent.click(await screen.findByRole('option', { name: 'English' }))

    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'Hello & welcome',
    )
    expect(getPlayback).toHaveBeenCalledTimes(2)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('main').querySelector('video')).toBe(initialVideo)
    expect(initialVideo).toHaveAttribute('src', 'http://gw/video/v1')
  })

  it('stops after a single retry when refreshed subtitle links still return 401', async () => {
    const stale = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/stale.vtt',
    })
    const stillExpired = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/still-expired.vtt',
    })
    const fetchSpy = mockVttFetch({
      [stale.url]: () => new Response('expired', { status: 401 }),
      [stillExpired.url]: () => new Response('expired', { status: 401 }),
    })

    let playbackCalls = 0
    const { getPlayback } = renderPlayer(() => {
      playbackCalls += 1
      return playbackCalls === 1
        ? playbackResponse({ subtitles: [stale] })
        : playbackResponse({ subtitles: [stillExpired] })
    })

    const video = await findNativeVideo()
    loadVideo(video)
    playTo(video, 2)

    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }))
    fireEvent.click(await screen.findByRole('option', { name: 'English' }))

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))
    expect(getPlayback).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
  })

  it('turns on English subtitles when the original audio is not English', async () => {
    const en = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/en.vtt',
    })
    mockVttFetch({ [en.url]: SAMPLE_EN_VTT })

    renderPlayer(() =>
      playbackResponse({ subtitles: [en], originalLanguage: 'ja' }),
    )
    const video = await findNativeVideo()
    loadVideo(video)
    playTo(video, 2)

    expect(await screen.findByTestId('subtitle-overlay')).toHaveTextContent(
      'Hello & welcome',
    )
  })

  it('keeps subtitles off for non-English audio once the viewer turned them off', async () => {
    const en = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/en.vtt',
    })
    mockVttFetch({ [en.url]: SAMPLE_EN_VTT })

    const first = renderPlayer(() =>
      playbackResponse({ subtitles: [en], originalLanguage: 'ja' }),
    )
    const firstVideo = await findNativeVideo()
    loadVideo(firstVideo)
    playTo(firstVideo, 2)
    await screen.findByTestId('subtitle-overlay')
    fireEvent.keyDown(window, { key: 'c' })
    expect(
      JSON.parse(window.localStorage.getItem(SUBTITLE_PREF_STORAGE_KEY)!),
    ).toEqual({ enabled: false, language: null, foreignAudioEnabled: false })
    first.unmount()

    renderPlayer(() =>
      playbackResponse({ subtitles: [en], originalLanguage: 'ko' }),
    )
    const video = await findNativeVideo()
    loadVideo(video)
    playTo(video, 2)
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
  })

  it('leaves subtitles off for English audio', async () => {
    const en = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/en.vtt',
    })
    mockVttFetch({ [en.url]: SAMPLE_EN_VTT })

    renderPlayer(() =>
      playbackResponse({ subtitles: [en], originalLanguage: 'en' }),
    )
    const video = await findNativeVideo()
    loadVideo(video)
    playTo(video, 2)
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
  })
})

describe('Player subtitles on touch screens', () => {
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

  it('mounts native track elements via blob URLs without CORS or desktop overlay, revokes on unmount, and syncs track changes', async () => {
    const en = makeSubtitleTrack({
      id: 'en-1',
      language: 'en',
      url: 'http://gw/sub/en.vtt',
    })
    const fr = makeSubtitleTrack({
      id: 'fr-1',
      language: 'fr',
      url: 'http://gw/sub/fr.vtt',
    })

    let releaseFetches!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseFetches = resolve
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      await gate
      const url = typeof input === 'string' ? input : input.toString()
      const body = url === en.url ? SAMPLE_EN_VTT : SAMPLE_FR_VTT
      return new Response(body, {
        status: 200,
        headers: { 'content-type': 'text/vtt' },
      })
    })

    let blobIndex = 0
    const createObjectURL = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => `blob:http://localhost/sub-${(blobIndex += 1)}`)
    const revokeObjectURL = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {})

    window.localStorage.setItem(
      SUBTITLE_PREF_STORAGE_KEY,
      JSON.stringify({ enabled: true, language: 'en' }),
    )

    const { unmount } = renderPlayer(() =>
      playbackResponse({ subtitles: [en, fr] }),
    )
    const video = await findNativeVideo()
    loadVideo(video)
    playTo(video, 2)

    // Attach a stub TextTrackList before native tracks finish loading, mirroring real browsers.
    const fakeTextTracks = Object.assign(new EventTarget(), {
      0: { mode: 'showing', label: 'English', language: 'en' },
      1: { mode: 'disabled', label: 'French', language: 'fr' },
      length: 2,
    })
    Object.defineProperty(video, 'textTracks', {
      configurable: true,
      value: fakeTextTracks,
    })
    const addTrackListener = vi.spyOn(fakeTextTracks, 'addEventListener')

    releaseFetches()

    await waitFor(() => expect(video.querySelectorAll('track')).toHaveLength(2))
    // The player listens for track switches in an effect that can run after the tracks render.
    await waitFor(() =>
      expect(addTrackListener).toHaveBeenCalledWith(
        'change',
        expect.any(Function),
      ),
    )
    const tracks = Array.from(video.querySelectorAll('track'))
    expect(video).not.toHaveAttribute('crossorigin')
    expect(screen.queryByTestId('subtitle-overlay')).toBeNull()
    expect(tracks[0]).toHaveAttribute('kind', 'subtitles')
    expect(tracks[0]).toHaveAttribute('src', 'blob:http://localhost/sub-1')
    expect(tracks[0]).toHaveAttribute('srclang', 'en')
    expect(tracks[0]).toHaveAttribute('label', 'English')
    expect(tracks[0]).toHaveAttribute('default')
    expect(tracks[1]).toHaveAttribute('src', 'blob:http://localhost/sub-2')
    expect(tracks[1]).not.toHaveAttribute('default')

    // Native track switch to French updates localStorage.
    fakeTextTracks[0].mode = 'disabled'
    fakeTextTracks[1].mode = 'showing'
    act(() => {
      fakeTextTracks.dispatchEvent(new Event('change'))
    })
    expect(
      JSON.parse(window.localStorage.getItem(SUBTITLE_PREF_STORAGE_KEY)!),
    ).toEqual({ enabled: true, language: 'fr', foreignAudioEnabled: true })

    // Turning native subtitles off updates localStorage while keeping last language.
    fakeTextTracks[1].mode = 'disabled'
    act(() => {
      fakeTextTracks.dispatchEvent(new Event('change'))
    })
    expect(
      JSON.parse(window.localStorage.getItem(SUBTITLE_PREF_STORAGE_KEY)!),
    ).toEqual({ enabled: false, language: 'fr', foreignAudioEnabled: true })

    unmount()
    expect(createObjectURL).toHaveBeenCalledTimes(2)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/sub-1')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/sub-2')
  })
})
