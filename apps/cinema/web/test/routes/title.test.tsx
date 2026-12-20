import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  TitleState,
  type GetTitleRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  GetRequestStatusesResponseSchema,
  RequestStatus,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, screen, waitFor, within } from '@testing-library/react'
import { REQUEST_STATUS_REFRESH_MS } from '#/components/sources/constants'
import { makeMovie } from '#test/support/cinema-catalog'
import { makeCast, makeDetails } from '#test/support/cinema-details'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import {
  movieTitle,
  outsideTitle,
  seriesTitle,
} from '#test/support/cinema-title'
import { getParagraph } from '#test/support/paragraph'
import { renderCinema } from '#test/support/render-cinema'
import { afterEach, describe, expect, it, vi } from 'vitest'

const ARRIVAL_TMDB_ID = 329865

const outsideArrival = outsideTitle(
  CatalogKind.MOVIE,
  ARRIVAL_TMDB_ID,
  { title: 'Arrival', releaseYear: 2016, ageRating: 'PG-13', score: 7.6 },
  makeDetails({
    // Outside cast comes from TMDB, without person IDs.
    cast: [
      makeCast('', 'Amy Adams', 'Louise Banks', 'https://art.test/p1'),
      makeCast('', 'Jeremy Renner', 'Ian Donnelly'),
    ],
  }),
)

describe('Outside title page', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows an outside movie from its TMDB address', async () => {
    const requests: GetTitleRequest[] = []
    renderCinema({
      initialPath: `/title/movie/${ARRIVAL_TMDB_ID}`,
      cinemaHandlers: {
        getTitle: (request) => {
          requests.push(request)
          return outsideArrival
        },
      },
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Arrival' }),
    ).toBeInTheDocument()
    expect(screen.getByText('2016')).toBeInTheDocument()
    expect(screen.getByText('PG-13')).toBeInTheDocument()
    expect(screen.getByText('TMDB score 7.6 out of 10')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Drama' })).toHaveAttribute(
      'href',
      '/browse?genre=g1',
    )
    expect(
      screen.getByRole('link', { name: 'Science Fiction' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Arrival overview.')).toBeInTheDocument()
    expect(getParagraph('Directed by Denis Villeneuve')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Trailer' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'My List' })).toBeInTheDocument()

    const cast = screen.getByRole('region', { name: 'Cast' })
    expect(within(cast).getByText('Amy Adams')).toBeInTheDocument()
    expect(within(cast).getByText('Jeremy Renner')).toBeInTheDocument()
    expect(within(cast).queryAllByRole('link')).toHaveLength(0)

    expect(requests[0]!.title).toEqual({
      case: 'tmdb',
      value: expect.objectContaining({
        kind: CatalogKind.MOVIE,
        tmdbId: ARRIVAL_TMDB_ID,
      }),
    })
  })

  it('shows an outside series', async () => {
    renderCinema({
      initialPath: '/title/series/95396',
      cinemaHandlers: {
        getTitle: () =>
          outsideTitle(CatalogKind.SERIES, 95396, { title: 'Severance' }),
      },
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Severance' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'My List' })).toBeInTheDocument()
  })

  it('moves a library movie to its library address', async () => {
    const movie = makeMovie({
      id: 'm-arrival',
      tmdbId: ARRIVAL_TMDB_ID,
      title: 'Arrival',
    })
    const { router, history } = renderCinema({
      initialPath: `/title/movie/${ARRIVAL_TMDB_ID}`,
      cinemaHandlers: { getTitle: () => movieTitle(movie) },
    })

    expect(
      await screen.findByRole('link', { name: 'Play' }),
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/movie/m-arrival')
    // The outside address is replaced, so Back does not bounce through it.
    expect(history.length).toBe(1)
  })

  it('moves a library series to its library address', async () => {
    const series = makeFullSeries(
      { id: 's-severance', tmdbId: 95396, title: 'Severance' },
      [makeEpisode(1, 1)],
    )
    const { router } = renderCinema({
      initialPath: '/title/series/95396',
      cinemaHandlers: { getTitle: () => seriesTitle(series) },
    })

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/series/s-severance'),
    )
  })

  it('moves to the library address when the viewer request turns Ready', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let ready = false
    const movie = makeMovie({
      id: 'm-arrival',
      tmdbId: ARRIVAL_TMDB_ID,
      title: 'Arrival',
    })
    const { router } = renderCinema({
      initialPath: `/title/movie/${ARRIVAL_TMDB_ID}`,
      cinemaHandlers: {
        getTitle: () =>
          ready
            ? movieTitle(movie)
            : outsideTitle(
                CatalogKind.MOVIE,
                ARRIVAL_TMDB_ID,
                { title: 'Arrival' },
                { state: TitleState.REQUESTED },
              ),
      },
      sourcesHandlers: {
        getRequestStatuses: (request) =>
          create(GetRequestStatusesResponseSchema, {
            titles: request.targets.map((target) => ({
              target,
              status: ready ? RequestStatus.READY : RequestStatus.REQUESTED,
            })),
          }),
      },
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Arrival' }),
    ).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(
      `/title/movie/${ARRIVAL_TMDB_ID}`,
    )

    ready = true
    await act(() => vi.advanceTimersByTimeAsync(REQUEST_STATUS_REFRESH_MS))

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/movie/m-arrival'),
    )
    expect(
      await screen.findByRole('link', { name: 'Play' }),
    ).toBeInTheDocument()
  })

  it('says an unknown TMDB ID is not found', async () => {
    renderCinema({
      initialPath: '/title/movie/999999999',
      cinemaHandlers: {
        getTitle: () => {
          throw new ConnectError('title not found', Code.NotFound)
        },
      },
    })

    expect(
      await screen.findByRole('heading', {
        name: "This title couldn't be found",
      }),
    ).toBeInTheDocument()
  })

  it.each(['/title/person/42', '/title/movie/1e3', '/title/movie/99999999999'])(
    'says %s is not found without asking',
    async (path) => {
      renderCinema({ initialPath: path })

      expect(
        await screen.findByRole('heading', {
          name: "This title couldn't be found",
        }),
      ).toBeInTheDocument()
    },
  )

  it('offers a retry when the title call fails', async () => {
    renderCinema({
      initialPath: `/title/movie/${ARRIVAL_TMDB_ID}`,
      cinemaHandlers: {
        getTitle: () => {
          throw new ConnectError('tmdb down', Code.Unavailable)
        },
      },
    })

    expect(
      await screen.findByText("Couldn't load this title."),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
  })
})
