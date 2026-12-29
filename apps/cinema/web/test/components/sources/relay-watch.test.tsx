import {
  create,
  fromJsonString,
  type MessageInitShape,
} from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  CatalogSeasonSummarySchema,
  GetPlaybackFileResponseSchema,
  GetPlaybackResponseSchema,
  GetTitleSeasonResponseSchema,
  QualityTier,
  ReportProgressResponseSchema,
  TitleState,
  type ReportProgressRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CancelMyRequestResponseSchema,
  CheckRequestableResponseSchema,
  GetRelayPlaybackResponseSchema,
  GetRequestStatusesResponseSchema,
  ListMyRequestsResponseSchema,
  MyRequestSchema,
  RelayPlaybackState,
  ReportPlayNowPlaybackRequestSchema,
  RequestMode,
  RequestStatus,
  RequestTitleResponseSchema,
  TitleLiveStatsSchema,
  ViewerStep,
  WatchRequestStatsResponseSchema,
  type CancelMyRequestRequest,
  type GetRelayPlaybackRequest,
  type ReportPlayNowPlaybackRequest,
  type RequestTitleRequest,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import {
  AUDIO_LANGUAGE_STORAGE_KEY,
  CAST_SENDER_SCRIPT_URL,
  FILE_CHECK_INTERVAL_MS,
  HLS_MIME_TYPE,
  PLAY_NOW_REPORT_DELAY_MS,
  QUALITY_CAP_STORAGE_KEY,
} from '#/components/player/constants'
import {
  RELAY_PLAYBACK_REFRESH_MS,
  REQUEST_STATUS_REFRESH_MS,
} from '#/components/sources/constants'
import type { JobProgress } from '#/components/sources/request-progress'
import { cinemaConfig } from '#/config'
import { confirmAudio } from '#test/support/audio-language'
import { makeEpisode } from '#test/support/cinema-series'
import { outsideTitle } from '#test/support/cinema-title'
import { renderCinema } from '#test/support/render-cinema'
import {
  failVideo,
  loadVideo,
  playTo,
  setPlaying,
  stubMediaPlayback,
} from '#test/support/video'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

const MOVIE = create(CatalogSearchResultSchema, {
  tmdbId: 693134,
  kind: CatalogKind.MOVIE,
  title: 'Dune: Part Two',
  releaseYear: 2024,
})
const SERIES = create(CatalogSearchResultSchema, {
  tmdbId: 90228,
  kind: CatalogKind.SERIES,
  title: 'Dune: Prophecy',
  releaseYear: 2024,
})
const SERIES_SEASONS = {
  seasons: [create(CatalogSeasonSummarySchema, { seasonNumber: 1 })],
}
const MOVIE_PATH = `/title/movie/${MOVIE.tmdbId}`
const SERIES_PATH = `/title/series/${SERIES.tmdbId}`

const HOUR_MS = 60 * 60 * 1000
const RELAY_URL = 'https://relay.example.test/v1/jobs/j1/index.m3u8?token=a'
const LIBRARY_URL = 'http://localhost:8080/v1/objects/o1/stream?token=b'
const FORBIDDEN_WORDS =
  /torrent|magnet|add-?on|source|seeder|relay|stream link|https?:\/\//i

function keyOf(target: SourceTarget | undefined): string {
  switch (target?.target.case) {
    case 'tmdbMovieId':
      return `movie:${target.target.value}`
    case 'episode':
      return `episode:${target.target.value.seasonNumber}:${target.target.value.episodeNumber}`
    default:
      return ''
  }
}

type RelayAnswer =
  | { state: 'none' }
  | { state: 'preparing' | 'still'; step?: ViewerStep; percent?: number }
  | { state: 'ready'; url: string; expiresInMs?: number }

// A fake server whose Play now answers the test moves forward by hand.
function renderPlayNow(
  initialPath: string,
  answer: RelayAnswer = { state: 'preparing' },
) {
  const statuses = new Map<string, RequestStatus>()
  // The running job's mode, step, and percent for each title on the title page.
  const jobs = new Map<string, JobProgress>()
  const requests: RequestTitleRequest[] = []
  const relayCalls: GetRelayPlaybackRequest[] = []
  // The quality cap of each library link asked for.
  const playbackCaps: Array<QualityTier | undefined> = []
  const reports: ReportProgressRequest[] = []
  const cancels: CancelMyRequestRequest[] = []
  const relay = { answer }
  // Live stats the stream adds to each title's job, keyed like jobs.
  const live = new Map<
    string,
    {
      step?: ViewerStep
      percent?: number
      placeInLine?: number
      live?: MessageInitShape<typeof TitleLiveStatsSchema>
    }
  >()
  const mine = { requests: [] as MessageInitShape<typeof MyRequestSchema>[] }
  // The library file once the download is stored, empty before.
  const library = {
    fileId: '',
    audio: {} as { mainAudioLanguage?: string; originalLanguage?: string },
  }

  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      getTitleSeason: (req) =>
        create(GetTitleSeasonResponseSchema, {
          seasonNumber: req.seasonNumber,
          episodes: [1, 2].map((episodeNumber) =>
            makeEpisode(1, episodeNumber, {
              id: '',
              available: false,
              state: TitleState.NOT_IN_LIBRARY,
              title: `Chapter 1.${episodeNumber}`,
            }),
          ),
          checked: true,
        }),
      getTitle: (req) => {
        const title = [MOVIE, SERIES].find(
          (result) =>
            req.title.case === 'tmdb' &&
            result.tmdbId === req.title.value.tmdbId,
        )
        if (!title) {
          throw new ConnectError('no such title', Code.NotFound)
        }
        return outsideTitle(
          title.kind,
          title.tmdbId,
          { title: title.title },
          title.kind === CatalogKind.SERIES ? SERIES_SEASONS : {},
        )
      },
      reportProgress: (req) => {
        reports.push(req)
        return create(ReportProgressResponseSchema)
      },
      getPlaybackFile: () =>
        create(GetPlaybackFileResponseSchema, { mediaFileId: library.fileId }),
      getPlayback: (req) => {
        expect(req.target?.target).toEqual({ case: 'movieId', value: 'm-9' })
        playbackCaps.push(req.capabilities?.maxQuality)
        return create(GetPlaybackResponseSchema, {
          sources: [
            {
              url: LIBRARY_URL,
              mimeType: 'application/vnd.apple.mpegurl',
              expiresAt: timestampFromDate(new Date(Date.now() + 6 * HOUR_MS)),
            },
          ],
          mediaFileId: library.fileId,
          movie: { id: 'm-9' },
          ...library.audio,
          qualityTiers: [
            QualityTier.QUALITY_TIER_1080P,
            QualityTier.QUALITY_TIER_720P,
          ],
        })
      },
    },
    sourcesHandlers: {
      checkRequestable: () =>
        create(CheckRequestableResponseSchema, { requestable: true }),
      getRequestStatuses: (req) =>
        create(GetRequestStatusesResponseSchema, {
          titles: req.targets.flatMap((target) => {
            const status = statuses.get(keyOf(target))
            return status === undefined
              ? []
              : [{ target, status, ...jobs.get(keyOf(target)) }]
          }),
        }),
      requestTitle: (req) => {
        requests.push(req)
        // A season never reaches these tests, so the request target reads as a single title.
        const key = keyOf(req.target as SourceTarget | undefined)
        statuses.set(key, RequestStatus.REQUESTED)
        // A Play now job stays Play now.
        if (jobs.get(key)?.mode !== RequestMode.ASAP) {
          jobs.set(key, { mode: req.mode, step: ViewerStep.WAITING_IN_LINE })
        }
        return create(RequestTitleResponseSchema)
      },
      getRelayPlayback: (req) => {
        relayCalls.push(req)
        const answer = relay.answer
        const mode = jobs.get(keyOf(req.target))?.mode
        switch (answer.state) {
          case 'none':
            throw new ConnectError('no play now job', Code.NotFound)
          case 'preparing':
            return create(GetRelayPlaybackResponseSchema, {
              state: RelayPlaybackState.PREPARING,
              mode,
              step: answer.step,
              percent: answer.percent,
            })
          case 'still':
            return create(GetRelayPlaybackResponseSchema, {
              state: RelayPlaybackState.STILL_PREPARING,
              libraryTarget: { target: { case: 'movieId', value: 'm-9' } },
              step: answer.step,
              percent: answer.percent,
            })
          case 'ready':
            return create(GetRelayPlaybackResponseSchema, {
              state: RelayPlaybackState.READY,
              stream: {
                url: answer.url,
                expiresAt: timestampFromDate(
                  new Date(Date.now() + (answer.expiresInMs ?? 6 * HOUR_MS)),
                ),
              },
              libraryTarget: { target: { case: 'movieId', value: 'm-9' } },
            })
        }
      },
      listMyRequests: () =>
        create(ListMyRequestsResponseSchema, { requests: mine.requests }),
      async *watchRequestStats(req, ctx) {
        while (!ctx.signal.aborted) {
          yield create(WatchRequestStatsResponseSchema, {
            titles: req.targets.map((target) => ({
              target,
              ...jobs.get(keyOf(target)),
              ...live.get(keyOf(target)),
            })),
          })
          await new Promise((resolve) => setTimeout(resolve, 1_000))
        }
      },
      cancelMyRequest: (req) => {
        cancels.push(req)
        mine.requests = mine.requests.filter(
          (request) => request.id !== req.requestId,
        )
        return create(CancelMyRequestResponseSchema)
      },
    },
  })
  return {
    ...rendered,
    statuses,
    jobs,
    requests,
    relayCalls,
    playbackCaps,
    reports,
    relay,
    mine,
    cancels,
    library,
    live,
  }
}

async function openTitle(name: string) {
  await screen.findByRole('heading', { level: 1, name })
}

// The Preparing screen is a main element too, so look the video up afresh each time.
function findVideo() {
  return waitFor(() => {
    const video = document.querySelector('main video')
    expect(video).not.toBeNull()
    return video as HTMLVideoElement
  })
}

async function waitForRefresh() {
  await act(() => vi.advanceTimersByTimeAsync(RELAY_PLAYBACK_REFRESH_MS))
}

const REPORT_PATH =
  '/api/rpc/lumavault.cinema.v1.CinemaSourcesService/ReportPlayNowPlayback'

// Viewing reports go out on their own keepalive fetch, so the test answers fetch directly.
function stubReportFetch({ fail = false } = {}) {
  const sent: ReportPlayNowPlaybackRequest[] = []
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body
    sent.push(
      fromJsonString(
        ReportPlayNowPlaybackRequestSchema,
        typeof body === 'string'
          ? body
          : new TextDecoder().decode(body as Uint8Array),
      ),
    )
    if (fail) {
      throw new TypeError('network down')
    }
    return new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetch)
  return { fetch, sent }
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

beforeEach(() => {
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
      'performance',
    ],
  })
  stubMediaPlayback()
  stubReportFetch()
  // jsdom has no MediaSource for hls.js, so the relay playlist plays as native HLS.
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
    (type) => (type === HLS_MIME_TYPE ? 'maybe' : ''),
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('Play now', () => {
  it('requests a movie, shows Preparing, then plays it and saves progress to its library title', async () => {
    const { requests, relayCalls, reports, relay, history, router } =
      renderPlayNow(MOVIE_PATH)
    await openTitle('Dune: Part Two')

    const playNow = await screen.findByRole('button', { name: 'Play now' })
    await waitFor(() => expect(playNow).toBeEnabled())
    fireEvent.click(playNow)
    await confirmAudio()

    await waitFor(() =>
      expect(history.location.pathname).toBe('/title/watch/movie/693134'),
    )
    expect(requests[0]?.mode).toBe(RequestMode.ASAP)
    expect(requests[0]?.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: MOVIE.tmdbId,
    })
    expect(await screen.findByRole('status')).toHaveTextContent('Preparing')
    expect(relayCalls[0]?.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: MOVIE.tmdbId,
    })
    // Full screen, with no top bar.
    expect(screen.queryByRole('banner')).toBeNull()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)

    relay.answer = { state: 'ready', url: RELAY_URL }
    await waitForRefresh()

    const video = await findVideo()
    expect(video).toHaveAttribute('src', RELAY_URL)
    expect(screen.getAllByText('Dune: Part Two').length).toBeGreaterThan(0)
    loadVideo(video)
    playTo(video, 12)
    await router.navigate({ to: '/' })
    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.target?.target).toEqual({
      case: 'movieId',
      value: 'm-9',
    })
    expect(reports[0]!.positionMs).toBe(12_000n)
  })

  it.each([
    [ViewerStep.UNSPECIFIED, 'Preparing', 'finding'],
    [ViewerStep.FINDING_A_COPY, 'Finding a copy', 'finding'],
    [ViewerStep.WAITING_IN_LINE, 'Waiting in line', 'finding'],
    [ViewerStep.CONNECTING, 'Connecting', 'connecting'],
    [ViewerStep.TRYING_ANOTHER_COPY, 'Trying another copy', 'connecting'],
    [ViewerStep.GETTING_READY_TO_PLAY, 'Getting ready to play', 'ready'],
    [ViewerStep.FINISHING_UP, 'Finishing up', 'ready'],
  ])(
    'shows step %i as %s with overall progress and loading steps',
    async (step, label, activeId) => {
      renderPlayNow('/title/watch/movie/693134', {
        state: 'preparing',
        step,
      })

      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(label),
      )
      expect(
        screen.getByRole('progressbar', { name: 'Overall progress' }),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('progressbar', { name: 'Downloaded' }),
      ).toBeNull()
      const steps = screen.getByRole('list', { name: 'Loading steps' })
      expect(
        steps.querySelector(`[data-step-id="${activeId}"]`),
      ).toHaveAttribute('data-step-state', 'current')
      expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
    },
  )

  it('shows Downloading with progress bars and no written percent, then the next copy', async () => {
    const { relay } = renderPlayNow('/title/watch/movie/693134', {
      state: 'preparing',
      step: ViewerStep.DOWNLOADING,
      percent: 42,
    })

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(/^Downloading$/),
    )
    expect(
      screen.getByRole('progressbar', { name: 'Downloaded' }),
    ).toHaveAttribute('aria-valuenow', '42')
    expect(
      screen.getByRole('progressbar', { name: 'Overall progress' }),
    ).toHaveAttribute('aria-valuenow', '56')
    expect(document.body.textContent).not.toMatch(/42%/)

    relay.answer = { state: 'preparing', step: ViewerStep.TRYING_ANOTHER_COPY }
    await waitForRefresh()
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Trying another copy',
      ),
    )
    expect(screen.queryByRole('progressbar', { name: 'Downloaded' })).toBeNull()
  })

  it('shows Downloading without a download bar while the size is unknown', async () => {
    renderPlayNow('/title/watch/movie/693134', {
      state: 'preparing',
      step: ViewerStep.DOWNLOADING,
    })

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(/^Downloading$/),
    )
    expect(screen.queryByRole('progressbar', { name: 'Downloaded' })).toBeNull()
    expect(
      screen.getByRole('progressbar', { name: 'Overall progress' }),
    ).toBeInTheDocument()
  })

  it('shows live speed and the place in line on the Preparing screen', async () => {
    const { live } = renderPlayNow('/title/watch/movie/693134', {
      state: 'preparing',
      step: ViewerStep.WAITING_IN_LINE,
    })
    const key = `movie:${MOVIE.tmdbId}`
    live.set(key, { step: ViewerStep.WAITING_IN_LINE, placeInLine: 2 })

    expect(await screen.findByTestId('download-stats')).toHaveTextContent(
      '2nd in line',
    )

    live.set(key, {
      step: ViewerStep.DOWNLOADING,
      percent: 10,
      live: {
        bytesPerSecond: 3n * 1024n * 1024n,
        secondsLeft: 300,
        connectedSources: 8,
        speedHistory: { bytesPerSecond: [3n * 1024n * 1024n] },
      },
    })
    await advance(1_000)
    await waitFor(() =>
      expect(screen.getByTestId('download-stats')).toHaveTextContent(
        '3 MB/s · 5 min left · 8 connections',
      ),
    )
    expect(screen.getByRole('button', { name: 'Show graph' })).toBeEnabled()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
  })

  it('shows the step while a title that started playing is held up', async () => {
    renderPlayNow('/title/watch/movie/693134', {
      state: 'still',
      step: ViewerStep.DOWNLOADING,
      percent: 7,
    })

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(/^Downloading$/),
    )
    expect(
      screen.getByRole('progressbar', { name: 'Downloaded' }),
    ).toHaveAttribute('aria-valuenow', '7')
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
  })

  it('cancels the viewer request after they confirm, then leaves', async () => {
    const { mine, cancels, history } = renderPlayNow(
      '/title/watch/movie/693134',
      { state: 'preparing', step: ViewerStep.CONNECTING },
    )
    mine.requests = [
      {
        id: 'r-done',
        target: { target: { case: 'tmdbMovieId', value: MOVIE.tmdbId } },
        step: ViewerStep.UNAVAILABLE,
      },
      {
        id: 'r-other',
        target: { target: { case: 'tmdbMovieId', value: 1 } },
        step: ViewerStep.CONNECTING,
      },
      {
        id: 'r-1',
        target: { target: { case: 'tmdbMovieId', value: MOVIE.tmdbId } },
        step: ViewerStep.CONNECTING,
      },
    ]

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Cancel this request?')
    expect(cancels).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
    await waitFor(() => expect(history.location.pathname).toBe('/'))
    expect(cancels).toEqual([expect.objectContaining({ requestId: 'r-1' })])
  })

  it('keeps waiting when the viewer backs out of Cancel', async () => {
    const { mine, cancels, history } = renderPlayNow(
      '/title/watch/movie/693134',
    )
    mine.requests = [
      {
        id: 'r-1',
        target: { target: { case: 'tmdbMovieId', value: MOVIE.tmdbId } },
        step: ViewerStep.WAITING_IN_LINE,
      },
    ]

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep waiting' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(cancels).toHaveLength(0)
    expect(history.location.pathname).toBe('/title/watch/movie/693134')
  })

  it('offers no Cancel for a title only someone else asked for', async () => {
    const { relayCalls } = renderPlayNow('/title/watch/movie/693134', {
      state: 'preparing',
      step: ViewerStep.CONNECTING,
    })

    await waitFor(() => expect(relayCalls.length).toBeGreaterThan(0))
    await waitForRefresh()
    expect(screen.getByRole('status')).toHaveTextContent('Connecting')
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  })

  it('offers no Cast button, even where the library player has one', async () => {
    cinemaConfig.castAppId = 'CAFE1234'
    Object.defineProperty(navigator, 'presentation', {
      configurable: true,
      value: {},
    })
    try {
      renderPlayNow('/title/watch/movie/693134', {
        state: 'ready',
        url: RELAY_URL,
      })
      loadVideo(await findVideo())

      expect(
        await screen.findByRole('button', { name: 'Full screen' }),
      ).toBeVisible()
      expect(screen.queryByRole('button', { name: 'Cast' })).toBeNull()
      expect(
        document.head.querySelector(`script[src="${CAST_SENDER_SCRIPT_URL}"]`),
      ).toBeNull()
    } finally {
      cinemaConfig.castAppId = ''
      Reflect.deleteProperty(navigator, 'presentation')
    }
  })

  it('gets a fresh link and carries on when the link stops working', async () => {
    const { relay, relayCalls } = renderPlayNow('/title/watch/movie/693134', {
      state: 'ready',
      url: 'https://relay.example.test/old',
    })

    const stale = await findVideo()
    loadVideo(stale)
    playTo(stale, 600)
    relay.answer = { state: 'ready', url: RELAY_URL }
    failVideo(stale, 2)

    const fresh = await waitFor(() => {
      const video = document.querySelector('main video')
      expect(video).toHaveAttribute('src', RELAY_URL)
      return video as HTMLVideoElement
    })
    loadVideo(fresh)
    expect(fresh.currentTime).toBe(600)
    expect(relayCalls.length).toBeGreaterThanOrEqual(2)
  })

  it('moves to the stored copy at the same position once the download is stored', async () => {
    const { library, reports, router } = renderPlayNow(
      '/title/watch/movie/693134',
      { state: 'ready', url: RELAY_URL },
    )

    const relayed = await findVideo()
    loadVideo(relayed)
    setPlaying(relayed, true)
    playTo(relayed, 600)
    await advance(FILE_CHECK_INTERVAL_MS)
    expect(relayed).toHaveAttribute('src', RELAY_URL)

    library.fileId = 'f1'
    await advance(FILE_CHECK_INTERVAL_MS)
    const stored = await waitFor(() => {
      const video = document.querySelector('main video')
      expect(video).toHaveAttribute('src', LIBRARY_URL)
      return video as HTMLVideoElement
    })
    loadVideo(stored)
    expect(stored.currentTime).toBe(600)
    // The stored copy is the one that was playing, so nothing is announced.
    expect(screen.queryByText('Quality upgraded')).toBeNull()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)

    playTo(stored, 640)
    await router.navigate({ to: '/' })
    await waitFor(() => expect(reports.length).toBeGreaterThan(0))
    expect(reports.at(-1)!.target?.target).toEqual({
      case: 'movieId',
      value: 'm-9',
    })
  })

  it.each([
    { pick: '', starts: 'Hindi' },
    { pick: 'te', starts: 'Telugu' },
  ])(
    'plays the stored copy in $starts when the viewer picked "$pick" for a Hindi title',
    async ({ pick, starts }) => {
      window.localStorage.setItem(
        AUDIO_LANGUAGE_STORAGE_KEY,
        JSON.stringify({ 'movie:m-9': pick }),
      )
      const tracks = [
        { label: 'English', language: 'en', enabled: true },
        { label: 'Telugu', language: 'te', enabled: false },
        { label: 'Hindi', language: 'hi', enabled: false },
      ]
      // Safari's list, empty while the title still downloads with its one audio track.
      const list = Object.assign(new EventTarget(), { length: 0 })
      Object.defineProperty(HTMLMediaElement.prototype, 'audioTracks', {
        configurable: true,
        get: () => list,
      })
      try {
        const { library } = renderPlayNow('/title/watch/movie/693134', {
          state: 'ready',
          url: RELAY_URL,
        })
        library.audio = { mainAudioLanguage: 'hi', originalLanguage: 'te' }
        const relayed = await findVideo()
        loadVideo(relayed)
        setPlaying(relayed, true)

        library.fileId = 'f1'
        await advance(FILE_CHECK_INTERVAL_MS)
        await waitFor(() =>
          expect(document.querySelector('main video')).toHaveAttribute(
            'src',
            LIBRARY_URL,
          ),
        )
        act(() => {
          Object.assign(list, tracks, { length: tracks.length })
          list.dispatchEvent(new Event('addtrack'))
        })
        await waitFor(() =>
          expect(
            tracks.filter((track) => track.enabled).map((track) => track.label),
          ).toEqual([starts]),
        )
      } finally {
        Reflect.deleteProperty(HTMLMediaElement.prototype, 'audioTracks')
      }
    },
  )

  it('offers the quality menu once the stored copy plays, at the saved cap', async () => {
    window.localStorage.setItem(
      QUALITY_CAP_STORAGE_KEY,
      String(QualityTier.QUALITY_TIER_720P),
    )
    const { library, playbackCaps } = renderPlayNow(
      '/title/watch/movie/693134',
      { state: 'ready', url: RELAY_URL },
    )

    const relayed = await findVideo()
    loadVideo(relayed)
    setPlaying(relayed, true)
    expect(screen.queryByRole('button', { name: 'Quality' })).toBeNull()

    library.fileId = 'f1'
    await advance(FILE_CHECK_INTERVAL_MS)
    fireEvent.click(await screen.findByRole('button', { name: 'Quality' }))
    expect(
      await screen.findByRole('menuitemradio', { name: '720p' }),
    ).toBeChecked()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Auto' }))

    await waitFor(() =>
      expect(playbackCaps).toEqual([
        QualityTier.QUALITY_TIER_720P,
        QualityTier.QUALITY_TIER_UNSPECIFIED,
      ]),
    )
  })

  it('plays the stored copy when the link fails after the download is stored', async () => {
    const { relay, library } = renderPlayNow('/title/watch/movie/693134', {
      state: 'ready',
      url: RELAY_URL,
    })

    const relayed = await findVideo()
    loadVideo(relayed)
    playTo(relayed, 300)
    relay.answer = { state: 'none' }
    library.fileId = 'f1'
    failVideo(relayed, 2)

    const stored = await waitFor(() => {
      const video = document.querySelector('main video')
      expect(video).toHaveAttribute('src', LIBRARY_URL)
      return video as HTMLVideoElement
    })
    loadVideo(stored)
    expect(stored.currentTime).toBe(300)
  })

  it('says the title is not ready when there is nothing to play', async () => {
    renderPlayNow('/title/watch/movie/693134', { state: 'none' })

    expect(
      await screen.findByRole('heading', {
        name: "This title isn't ready to play.",
      }),
    ).toBeInTheDocument()
  })

  it('opens an episode the same way, and seasons offer only Request', async () => {
    const { requests, history } = renderPlayNow(SERIES_PATH)
    await openTitle('Dune: Prophecy')

    await screen.findByRole('button', { name: 'Request Season 1' })
    expect(
      screen.queryByRole('button', { name: 'Play Season 1 now' }),
    ).not.toBeInTheDocument()
    const playNow = await screen.findByRole('button', {
      name: 'Play episode 2 now',
    })
    await waitFor(() => expect(playNow).toBeEnabled())
    fireEvent.click(playNow)
    await confirmAudio()

    await waitFor(() =>
      expect(history.location.pathname).toBe('/title/watch/episode/90228/1/2'),
    )
    expect(requests[0]?.mode).toBe(RequestMode.ASAP)
    expect(requests[0]?.target?.target).toEqual({
      case: 'episode',
      value: expect.objectContaining({
        tmdbSeriesId: SERIES.tmdbId,
        seasonNumber: 1,
        episodeNumber: 2,
      }),
    })
    expect(await screen.findByRole('status')).toHaveTextContent('Preparing')
  })

  it('shows Play and Downloading to library for a title already requested', async () => {
    const { statuses, requests, history } = renderPlayNow(MOVIE_PATH)
    statuses.set(`movie:${MOVIE.tmdbId}`, RequestStatus.PREPARING)
    await openTitle('Dune: Part Two')

    expect(
      await screen.findByText('Downloading to library'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Play' }))

    await waitFor(() =>
      expect(history.location.pathname).toBe('/title/watch/movie/693134'),
    )
    expect(requests[0]?.mode).toBe(RequestMode.ASAP)
  })
})

describe('Joining a running job', () => {
  it('shows Play and Downloading to library with progress, joining the running mode', async () => {
    const { statuses, jobs, requests, history } = renderPlayNow(MOVIE_PATH)
    const key = `movie:${MOVIE.tmdbId}`
    statuses.set(key, RequestStatus.PREPARING)
    jobs.set(key, {
      mode: RequestMode.ASAP,
      step: ViewerStep.DOWNLOADING,
      percent: 10,
    })
    await openTitle('Dune: Part Two')

    const join = await screen.findByRole('button', { name: 'Play' })
    expect(screen.queryByRole('button', { name: 'Play now' })).toBeNull()
    expect(screen.getByTestId('request-progress')).toHaveTextContent(
      'Downloading to library',
    )
    expect(
      screen.getByRole('progressbar', { name: 'Downloading to library' }),
    ).toHaveAttribute('aria-valuenow', '40')

    jobs.set(key, {
      mode: RequestMode.ASAP,
      step: ViewerStep.FINISHING_UP,
    })
    await act(() => vi.advanceTimersByTimeAsync(REQUEST_STATUS_REFRESH_MS))
    await waitFor(() =>
      expect(screen.getByTestId('request-progress')).toHaveTextContent(
        'Downloading to library · Finishing up',
      ),
    )
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)

    fireEvent.click(join)
    await waitFor(() =>
      expect(history.location.pathname).toBe('/title/watch/movie/693134'),
    )
    expect(requests[0]?.mode).toBe(RequestMode.ASAP)
  })

  it('shows Play and the active step while a Play now job runs', async () => {
    const { statuses, jobs } = renderPlayNow(MOVIE_PATH)
    const key = `movie:${MOVIE.tmdbId}`
    statuses.set(key, RequestStatus.REQUESTED)
    jobs.set(key, { mode: RequestMode.ASAP, step: ViewerStep.CONNECTING })
    await openTitle('Dune: Part Two')

    expect(await screen.findByRole('button', { name: 'Play' })).toBeEnabled()
    expect(screen.getByTestId('request-progress')).toHaveTextContent(
      'Downloading to library · Connecting',
    )
  })
})

describe('Play now viewing reports', () => {
  it('sends the first frame time at once and buffering spells in a batch', async () => {
    const { fetch, sent } = stubReportFetch()
    renderPlayNow('/title/watch/movie/693134', {
      state: 'ready',
      url: RELAY_URL,
    })

    const video = await findVideo()
    loadVideo(video)
    await advance(1_500)
    fireEvent.loadedData(video)

    await waitFor(() => expect(sent).toHaveLength(1))
    expect(String(fetch.mock.calls[0]![0])).toContain(REPORT_PATH)
    expect(fetch.mock.calls[0]![1]?.keepalive).toBe(true)
    expect(sent[0]!.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: MOVIE.tmdbId,
    })
    expect(sent[0]!.firstFrameMs).toBeGreaterThanOrEqual(1_500)
    expect(sent[0]!.buffering).toEqual([])

    setPlaying(video, true)
    fireEvent.playing(video)
    // A stall too short to notice is not a spell.
    playTo(video, 60)
    fireEvent.waiting(video)
    await advance(50)
    fireEvent.playing(video)
    // A wait after the viewer jumps ahead.
    fireEvent.seeking(video)
    playTo(video, 300)
    fireEvent.waiting(video)
    await advance(2_000)
    fireEvent.playing(video)
    // A wait during plain playback.
    playTo(video, 420)
    fireEvent.waiting(video)
    await advance(800)
    fireEvent.playing(video)
    expect(sent).toHaveLength(1)

    await advance(PLAY_NOW_REPORT_DELAY_MS)
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]!.firstFrameMs).toBeUndefined()
    const spells = sent[1]!.buffering
    expect(spells).toHaveLength(2)
    expect(spells[0]).toMatchObject({ positionSeconds: 300, afterSeek: true })
    expect(spells[0]!.durationMs).toBeGreaterThanOrEqual(2_000)
    expect(spells[1]).toMatchObject({ positionSeconds: 420, afterSeek: false })
    expect(spells[1]!.durationMs).toBeGreaterThanOrEqual(800)
  })

  it('sends a wait the viewer leaves during, with its length so far', async () => {
    const { sent } = stubReportFetch()
    const { router } = renderPlayNow('/title/watch/movie/693134', {
      state: 'ready',
      url: RELAY_URL,
    })

    const video = await findVideo()
    loadVideo(video)
    fireEvent.loadedData(video)
    setPlaying(video, true)
    fireEvent.playing(video)
    playTo(video, 90)
    fireEvent.waiting(video)
    await advance(4_000)
    await router.navigate({ to: '/' })

    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]!.buffering).toHaveLength(1)
    expect(sent[1]!.buffering[0]).toMatchObject({ positionSeconds: 90 })
    expect(sent[1]!.buffering[0]!.durationMs).toBeGreaterThanOrEqual(4_000)
  })

  it('keeps playing when the report call fails', async () => {
    const { fetch } = stubReportFetch({ fail: true })
    const { reports, router } = renderPlayNow('/title/watch/movie/693134', {
      state: 'ready',
      url: RELAY_URL,
    })

    const video = await findVideo()
    loadVideo(video)
    fireEvent.loadedData(video)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    setPlaying(video, true)
    fireEvent.playing(video)
    playTo(video, 30)
    fireEvent.waiting(video)
    await advance(1_000)
    fireEvent.playing(video)
    playTo(video, 45)

    expect(document.querySelector('main video')).toBe(video)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await router.navigate({ to: '/' })
    await waitFor(() => expect(reports).toHaveLength(1))
    expect(reports[0]!.positionMs).toBe(45_000n)
  })
})
