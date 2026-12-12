import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  SearchCatalogResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  ListCatalogSeasonsResponseSchema,
  RequestStatus,
  TitleLiveStatsSchema,
  ViewerStep,
  WatchRequestStatsResponseSchema,
  type GetRequestStatusesRequest,
  type SourceTarget,
  type WatchRequestStatsRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  LIVE_STREAM_RETRY_MS,
  LIVE_STREAM_STALL_MS,
} from '@lumavault/ui/hooks/use-live-stream'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { REQUEST_STATUS_REFRESH_MS } from '#/components/sources/constants'
import { renderCinema } from '#test/support/render-cinema'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
const MOVIE_KEY = `movie:${MOVIE.tmdbId}`
const MB = 1024n * 1024n

type LiveInit = MessageInitShape<typeof TitleLiveStatsSchema>

interface LiveTitle {
  step: ViewerStep
  percent?: number
  placeInLine?: number
  live?: LiveInit
}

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

// A fake server whose statuses and live stream the test moves forward by hand.
function renderLive(initialPath: string) {
  const statuses = new Map<string, RequestStatus>()
  const live = new Map<string, LiveTitle>()
  const polls: GetRequestStatusesRequest[] = []
  const opens: WatchRequestStatsRequest[] = []
  // Set by a test to make the stream fail, as when the network drops, or go quiet, as when
  // the connection is half-open.
  const server = { down: false, stalled: false }

  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      searchCatalog: () =>
        create(SearchCatalogResponseSchema, { results: [MOVIE, SERIES] }),
    },
    sourcesHandlers: {
      checkRequestable: () =>
        create(CheckRequestableResponseSchema, { requestable: true }),
      listCatalogSeasons: () =>
        create(ListCatalogSeasonsResponseSchema, {
          seasons: [
            {
              summary: { seasonNumber: 1, episodeCount: 4 },
              episodes: [1, 2, 3, 4].map((episodeNumber) => ({
                episodeNumber,
                title: `Chapter 1.${episodeNumber}`,
              })),
            },
          ],
        }),
      getRequestStatuses: (req) => {
        polls.push(req)
        return create(GetRequestStatusesResponseSchema, {
          titles: req.targets.flatMap((target) => {
            const status = statuses.get(keyOf(target))
            return status === undefined ? [] : [{ target, status }]
          }),
        })
      },
      async *watchRequestStats(req, ctx) {
        opens.push(req)
        while (!ctx.signal.aborted) {
          if (server.down) {
            throw new ConnectError('down', Code.Unavailable)
          }
          if (server.stalled) {
            await new Promise((resolve) =>
              ctx.signal.addEventListener('abort', resolve),
            )
            return
          }
          yield create(WatchRequestStatsResponseSchema, {
            titles: req.targets.map((target) => ({
              target,
              ...live.get(keyOf(target)),
            })),
          })
          await new Promise((resolve) => setTimeout(resolve, 1_000))
        }
      },
    },
  })
  return { ...rendered, statuses, live, polls, opens, server }
}

async function openTitle(name: string) {
  fireEvent.click(await screen.findByRole('link', { name }))
  await screen.findByRole('heading', { level: 1, name })
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

function downloading(bytesPerSecond: bigint, secondsLeft?: number): LiveTitle {
  return {
    step: ViewerStep.DOWNLOADING,
    percent: 40,
    live: {
      bytesPerSecond,
      secondsLeft,
      connectedSources: 12,
      speedHistory: { bytesPerSecond: [2n * MB, 4n * MB] },
    },
  }
}

describe('Live download stats', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('updates each second from the stream and stops polling while it is open', async () => {
    const { statuses, live, polls, opens } = renderLive('/discover?q=dune')
    statuses.set(MOVIE_KEY, RequestStatus.PREPARING)
    live.set(MOVIE_KEY, downloading(4n * MB, 180))
    await openTitle('Dune: Part Two')

    const stats = await screen.findByTestId('download-stats')
    expect(stats).toHaveTextContent('4 MB/s · 3 min left · 12 connections')

    live.set(MOVIE_KEY, downloading(5n * MB, 30))
    await advance(1_000)
    await waitFor(() =>
      expect(screen.getByTestId('download-stats')).toHaveTextContent(
        '5 MB/s · Under 1 min left · 12 connections',
      ),
    )

    const pollsBefore = polls.length
    await advance(REQUEST_STATUS_REFRESH_MS * 3)
    expect(polls).toHaveLength(pollsBefore)
    expect(opens).toHaveLength(1)
  })

  it('polls again while the stream is down and reopens it', async () => {
    const { statuses, live, polls, opens, server } =
      renderLive('/discover?q=dune')
    statuses.set(MOVIE_KEY, RequestStatus.PREPARING)
    live.set(MOVIE_KEY, downloading(4n * MB))
    await openTitle('Dune: Part Two')
    await screen.findByTestId('download-stats')

    server.down = true
    await advance(1_000)
    await waitFor(() =>
      expect(screen.queryByTestId('download-stats')).toBeNull(),
    )
    const pollsBefore = polls.length
    await advance(REQUEST_STATUS_REFRESH_MS)
    await waitFor(() => expect(polls.length).toBeGreaterThan(pollsBefore))

    server.down = false
    await advance(LIVE_STREAM_RETRY_MS)
    expect(await screen.findByTestId('download-stats')).toHaveTextContent(
      '4 MB/s · 12 connections',
    )
    expect(opens.length).toBeGreaterThan(1)
  })

  it('shows the place in line while queued, and Ready once the stream says so', async () => {
    const { statuses, live } = renderLive('/discover?q=dune')
    statuses.set(MOVIE_KEY, RequestStatus.REQUESTED)
    live.set(MOVIE_KEY, { step: ViewerStep.WAITING_IN_LINE, placeInLine: 3 })
    await openTitle('Dune: Part Two')

    expect(await screen.findByTestId('download-stats')).toHaveTextContent(
      '3rd in line',
    )
    expect(screen.queryByRole('button', { name: 'Show graph' })).toBeNull()

    statuses.set(MOVIE_KEY, RequestStatus.READY)
    live.set(MOVIE_KEY, { step: ViewerStep.READY })
    await advance(1_000)
    await waitFor(() =>
      expect(
        document.querySelector('[data-request-status="ready"]'),
      ).toBeInTheDocument(),
    )
  })

  it('opens the speed graph', async () => {
    const { statuses, live } = renderLive('/discover?q=dune')
    statuses.set(MOVIE_KEY, RequestStatus.PREPARING)
    live.set(MOVIE_KEY, downloading(4n * MB, 600))
    await openTitle('Dune: Part Two')

    fireEvent.click(await screen.findByRole('button', { name: 'Show graph' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Download speed',
    })
    expect(within(dialog).getByTestId('speed-graph')).toBeInTheDocument()
  })

  it('opens one stream for a whole episode list', async () => {
    const { statuses, live, opens } = renderLive('/discover?q=prophecy')
    for (const episode of [1, 2, 3]) {
      statuses.set(`episode:1:${episode}`, RequestStatus.PREPARING)
      live.set(`episode:1:${episode}`, downloading(BigInt(episode) * MB))
    }
    await openTitle('Dune: Prophecy')

    await waitFor(() =>
      expect(screen.getAllByTestId('download-stats')).toHaveLength(3),
    )
    await advance(3_000)
    expect(opens).toHaveLength(1)
    expect(opens[0]?.targets.map(keyOf)).toEqual([
      'episode:1:1',
      'episode:1:2',
      'episode:1:3',
      'episode:1:4',
    ])
  })

  it('polls again when the stream goes quiet', async () => {
    const { statuses, live, polls, server } = renderLive('/discover?q=dune')
    statuses.set(MOVIE_KEY, RequestStatus.PREPARING)
    live.set(MOVIE_KEY, downloading(4n * MB))
    await openTitle('Dune: Part Two')
    await screen.findByTestId('download-stats')

    server.stalled = true
    const pollsBefore = polls.length
    await advance(LIVE_STREAM_STALL_MS)
    await advance(REQUEST_STATUS_REFRESH_MS)
    await waitFor(() => expect(polls.length).toBeGreaterThan(pollsBefore))
    expect(screen.queryByTestId('download-stats')).toBeNull()
  })

  it('reloads the status when the request is withdrawn elsewhere', async () => {
    const { statuses, live } = renderLive('/discover?q=dune')
    statuses.set(MOVIE_KEY, RequestStatus.PREPARING)
    live.set(MOVIE_KEY, downloading(4n * MB))
    await openTitle('Dune: Part Two')
    await screen.findByTestId('download-stats')

    statuses.delete(MOVIE_KEY)
    live.delete(MOVIE_KEY)
    await advance(1_000)
    expect(
      await screen.findByRole('button', { name: 'When ready' }),
    ).toBeEnabled()
  })

  it('opens no stream while nothing is on its way', async () => {
    const { opens } = renderLive('/discover?q=dune')
    await openTitle('Dune: Part Two')
    await screen.findByRole('button', { name: 'When ready' })
    await advance(REQUEST_STATUS_REFRESH_MS)
    expect(opens).toHaveLength(0)
  })
})
