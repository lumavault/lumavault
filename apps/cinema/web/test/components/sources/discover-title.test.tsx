import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  GetMovieResponseSchema,
  GetSeriesResponseSchema,
  SearchCatalogResponseSchema,
  type CatalogSearchResult,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  ListCatalogSeasonsResponseSchema,
  RequestStatus,
  RequestTitleResponseSchema,
  type RequestTitleRequest,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { REQUEST_STATUS_REFRESH_MS } from '#/components/sources/constants'
import { makeMovie } from '#test/support/cinema-data'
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

const FORBIDDEN_WORDS =
  /torrent|magnet|add-?on|source|seeder|stream link|https?:\/\//i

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

// A fake server whose statuses and library the test moves forward by hand.
function renderRequests(initialPath: string) {
  const statuses = new Map<string, RequestStatus>()
  const library = new Map<number, string>()
  const requests: RequestTitleRequest[] = []
  const inLibrary = (result: CatalogSearchResult) => {
    const libraryId = library.get(result.tmdbId)
    return libraryId
      ? create(CatalogSearchResultSchema, {
          ...result,
          inLibrary: true,
          libraryId,
        })
      : result
  }

  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      searchCatalog: () =>
        create(SearchCatalogResponseSchema, {
          results: [MOVIE, SERIES].map(inLibrary),
        }),
      getMovie: (req) =>
        create(GetMovieResponseSchema, {
          movie: makeMovie({ id: req.movieId, title: 'Dune: Part Two' }),
        }),
      getSeries: () => create(GetSeriesResponseSchema),
    },
    sourcesHandlers: {
      checkRequestable: () =>
        create(CheckRequestableResponseSchema, { requestable: true }),
      listCatalogSeasons: () =>
        create(ListCatalogSeasonsResponseSchema, {
          seasons: [2, 1].map((seasonNumber) => ({
            summary: { seasonNumber, episodeCount: 3 },
            episodes: [1, 2, 3].map((episodeNumber) => ({
              episodeNumber,
              title: `Chapter ${seasonNumber}.${episodeNumber}`,
            })),
          })),
        }),
      getRequestStatuses: (req) =>
        create(GetRequestStatusesResponseSchema, {
          titles: req.targets.map((target) => ({
            target,
            status: statuses.get(keyOf(target)) ?? RequestStatus.NOT_REQUESTED,
          })),
        }),
      requestTitle: (req) => {
        requests.push(req)
        const target = req.target?.target
        if (target?.case === 'tmdbMovieId' && library.has(target.value)) {
          throw new ConnectError('in library', Code.AlreadyExists)
        }
        const keys =
          target?.case === 'tmdbMovieId'
            ? [`movie:${target.value}`]
            : target?.case === 'episode'
              ? [
                  `episode:${target.value.seasonNumber}:${target.value.episodeNumber}`,
                ]
              : target?.case === 'season'
                ? [1, 2, 3].map(
                    (episode) =>
                      `episode:${target.value.seasonNumber}:${episode}`,
                  )
                : []
        for (const key of keys) {
          statuses.set(key, RequestStatus.REQUESTED)
        }
        return create(RequestTitleResponseSchema)
      },
    },
  })
  return { ...rendered, statuses, library, requests }
}

async function openTitle(name: string) {
  fireEvent.click(await screen.findByRole('link', { name }))
  await screen.findByRole('heading', { level: 1, name })
}

async function refresh() {
  await act(() => vi.advanceTimersByTimeAsync(REQUEST_STATUS_REFRESH_MS))
}

describe('Request on the Discovery title page', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('requests a movie, follows it to Ready, then opens its library page', async () => {
    const { statuses, library, requests, history } =
      renderRequests('/discover?q=dune')
    await openTitle('Dune: Part Two')

    const request = await screen.findByRole('button', { name: 'Request' })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)

    expect(
      await screen.findByRole('button', { name: 'Requested' }),
    ).toBeDisabled()
    expect(requests[0]?.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: MOVIE.tmdbId,
    })

    statuses.set(`movie:${MOVIE.tmdbId}`, RequestStatus.PREPARING)
    await refresh()
    expect(
      await screen.findByRole('button', { name: 'Preparing' }),
    ).toBeDisabled()
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)

    statuses.set(`movie:${MOVIE.tmdbId}`, RequestStatus.READY)
    library.set(MOVIE.tmdbId, 'm-2')
    await refresh()
    await waitFor(() => expect(history.location.pathname).toBe('/movie/m-2'))
  })

  it('offers Request again when a movie is Unavailable', async () => {
    const { statuses, requests } = renderRequests('/discover?q=dune')
    statuses.set(`movie:${MOVIE.tmdbId}`, RequestStatus.UNAVAILABLE)
    await openTitle('Dune: Part Two')

    expect(await screen.findByText('Unavailable')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Request again' }))

    expect(
      await screen.findByRole('button', { name: 'Requested' }),
    ).toBeInTheDocument()
    expect(requests).toHaveLength(1)
  })

  it('lists seasons, requests a whole season, and counts its Ready episodes', async () => {
    const { statuses, library, requests, history } = renderRequests(
      '/discover?q=prophecy',
    )
    await openTitle('Dune: Prophecy')

    const episodes = await screen.findByRole('list', { name: 'Episodes' })
    expect(episodes).toHaveTextContent('Chapter 1.1')
    expect(screen.getByRole('combobox', { name: 'Season' })).toHaveTextContent(
      'Season 1',
    )

    fireEvent.click(
      await screen.findByRole('button', { name: 'Request Season 1' }),
    )
    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.target?.target).toEqual({
      case: 'season',
      value: expect.objectContaining({
        tmdbSeriesId: SERIES.tmdbId,
        seasonNumber: 1,
      }),
    })
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Requested' })).toHaveLength(
        3,
      ),
    )
    expect(screen.getByTestId('season-ready-count')).toHaveTextContent(
      '0 of 3 Ready',
    )
    expect(
      screen.queryByRole('button', { name: 'Request Season 1' }),
    ).not.toBeInTheDocument()

    statuses.set('episode:1:1', RequestStatus.READY)
    statuses.set('episode:1:2', RequestStatus.PREPARING)
    library.set(SERIES.tmdbId, 's-1')
    await refresh()

    expect(await screen.findByText('Ready')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Preparing' }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('season-ready-count')).toHaveTextContent(
      '1 of 3 Ready',
    )
    // The series stays here so the other episodes stay in view.
    expect(
      await screen.findByRole('link', { name: 'Open in library' }),
    ).toHaveAttribute('href', '/series/s-1')
    expect(history.location.pathname).toBe('/discover/series/90228')
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
  })

  it('requests a single episode', async () => {
    const { requests } = renderRequests('/discover?q=prophecy')
    await openTitle('Dune: Prophecy')

    fireEvent.click(
      await screen.findByRole('button', { name: 'Request episode 2' }),
    )

    expect(
      await screen.findByRole('button', { name: 'Requested' }),
    ).toBeInTheDocument()
    expect(requests[0]?.target?.target).toEqual({
      case: 'episode',
      value: expect.objectContaining({
        tmdbSeriesId: SERIES.tmdbId,
        seasonNumber: 1,
        episodeNumber: 2,
      }),
    })
    expect(screen.getByTestId('season-ready-count')).toHaveTextContent(
      '0 of 3 Ready',
    )
    expect(
      screen.getByRole('button', { name: 'Request Season 1' }),
    ).toBeInTheDocument()
  })
})
