import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  ReportProgressResponseSchema,
  SearchCatalogResponseSchema,
  type ReportProgressRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CheckRequestableResponseSchema,
  GetRelayPlaybackResponseSchema,
  GetRequestStatusesResponseSchema,
  ListCatalogSeasonsResponseSchema,
  RelayPlaybackState,
  RelayStreamFormat,
  RequestMode,
  RequestStatus,
  RequestTitleResponseSchema,
  type GetRelayPlaybackRequest,
  type RequestTitleRequest,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { RELAY_PLAYBACK_REFRESH_MS } from '#/components/sources/constants'
import { renderCinema } from '#test/support/render-cinema'
import {
  failVideo,
  loadVideo,
  playTo,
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

const HOUR_MS = 60 * 60 * 1000
const RELAY_URL = 'https://relay.example.test/v1/jobs/j1/stream?token=a'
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
  | { state: 'none' | 'preparing' | 'still' }
  | { state: 'ready'; url: string; expiresInMs?: number }

// A fake server whose Play now answers the test moves forward by hand.
function renderPlayNow(
  initialPath: string,
  answer: RelayAnswer = { state: 'preparing' },
) {
  const statuses = new Map<string, RequestStatus>()
  const requests: RequestTitleRequest[] = []
  const relayCalls: GetRelayPlaybackRequest[] = []
  const reports: ReportProgressRequest[] = []
  const relay = { answer }

  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      searchCatalog: () =>
        create(SearchCatalogResponseSchema, { results: [MOVIE, SERIES] }),
      reportProgress: (req) => {
        reports.push(req)
        return create(ReportProgressResponseSchema)
      },
    },
    sourcesHandlers: {
      checkRequestable: () =>
        create(CheckRequestableResponseSchema, { requestable: true }),
      listCatalogSeasons: () =>
        create(ListCatalogSeasonsResponseSchema, {
          seasons: [
            {
              summary: { seasonNumber: 1, episodeCount: 2 },
              episodes: [1, 2].map((episodeNumber) => ({
                episodeNumber,
                title: `Chapter 1.${episodeNumber}`,
              })),
            },
          ],
        }),
      getRequestStatuses: (req) =>
        create(GetRequestStatusesResponseSchema, {
          titles: req.targets.flatMap((target) => {
            const status = statuses.get(keyOf(target))
            return status === undefined ? [] : [{ target, status }]
          }),
        }),
      requestTitle: (req) => {
        requests.push(req)
        const target = req.target?.target
        if (target?.case === 'tmdbMovieId') {
          statuses.set(`movie:${target.value}`, RequestStatus.REQUESTED)
        }
        if (target?.case === 'episode') {
          statuses.set(
            `episode:${target.value.seasonNumber}:${target.value.episodeNumber}`,
            RequestStatus.REQUESTED,
          )
        }
        return create(RequestTitleResponseSchema)
      },
      getRelayPlayback: (req) => {
        relayCalls.push(req)
        const answer = relay.answer
        switch (answer.state) {
          case 'none':
            throw new ConnectError('no play now job', Code.NotFound)
          case 'preparing':
            return create(GetRelayPlaybackResponseSchema, {
              state: RelayPlaybackState.PREPARING,
            })
          case 'still':
            return create(GetRelayPlaybackResponseSchema, {
              state: RelayPlaybackState.STILL_PREPARING,
              libraryTarget: { target: { case: 'movieId', value: 'm-9' } },
            })
          case 'ready':
            return create(GetRelayPlaybackResponseSchema, {
              state: RelayPlaybackState.READY,
              stream: {
                url: answer.url,
                format: RelayStreamFormat.FILE,
                expiresAt: timestampFromDate(
                  new Date(Date.now() + (answer.expiresInMs ?? 6 * HOUR_MS)),
                ),
              },
              libraryTarget: { target: { case: 'movieId', value: 'm-9' } },
            })
        }
      },
    },
  })
  return { ...rendered, statuses, requests, relayCalls, reports, relay }
}

async function openTitle(name: string) {
  fireEvent.click(await screen.findByRole('link', { name }))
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

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  stubMediaPlayback()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Play now', () => {
  it('requests a movie, shows Preparing, then plays it and saves progress to its library title', async () => {
    const { requests, relayCalls, reports, relay, history, router } =
      renderPlayNow('/discover?q=dune')
    await openTitle('Dune: Part Two')

    const playNow = await screen.findByRole('button', { name: 'Play now' })
    await waitFor(() => expect(playNow).toBeEnabled())
    fireEvent.click(playNow)

    await waitFor(() =>
      expect(history.location.pathname).toBe('/discover/watch/movie/693134'),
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

  it('shows Still preparing while the title is held up', async () => {
    renderPlayNow('/discover/watch/movie/693134', { state: 'still' })

    expect(await screen.findByText('Still preparing')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
  })

  it('gets a fresh link and carries on when the link stops working', async () => {
    const { relay, relayCalls } = renderPlayNow(
      '/discover/watch/movie/693134',
      { state: 'ready', url: 'https://relay.example.test/old' },
    )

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

  it('says the title is not ready when there is nothing to play', async () => {
    renderPlayNow('/discover/watch/movie/693134', { state: 'none' })

    expect(
      await screen.findByRole('heading', {
        name: "This title isn't ready to play.",
      }),
    ).toBeInTheDocument()
  })

  it('opens an episode the same way, and seasons offer only When ready', async () => {
    const { requests, history } = renderPlayNow('/discover?q=prophecy')
    await openTitle('Dune: Prophecy')

    await screen.findByRole('button', { name: 'Request Season 1 when ready' })
    expect(
      screen.queryByRole('button', { name: 'Play Season 1 now' }),
    ).not.toBeInTheDocument()
    const playNow = await screen.findByRole('button', {
      name: 'Play episode 2 now',
    })
    await waitFor(() => expect(playNow).toBeEnabled())
    fireEvent.click(playNow)

    await waitFor(() =>
      expect(history.location.pathname).toBe(
        '/discover/watch/episode/90228/1/2',
      ),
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

  it('keeps Play now on offer for a title already requested', async () => {
    const { statuses, requests, history } = renderPlayNow('/discover?q=dune')
    statuses.set(`movie:${MOVIE.tmdbId}`, RequestStatus.PREPARING)
    await openTitle('Dune: Part Two')

    expect(
      await screen.findByRole('button', { name: 'Preparing' }),
    ).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Play now' }))

    await waitFor(() =>
      expect(history.location.pathname).toBe('/discover/watch/movie/693134'),
    )
    expect(requests[0]?.mode).toBe(RequestMode.ASAP)
  })
})
