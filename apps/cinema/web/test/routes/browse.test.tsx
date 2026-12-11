import { create } from '@bufbuild/protobuf'
import {
  ListMoviesResponseSchema,
  ListSeriesResponseSchema,
  type ListMoviesRequest,
  type ListSeriesRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
import {
  scrollObservedIntoView,
  useFakeIntersectionObserver,
} from '#test/support/intersection'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

useFakeIntersectionObserver()

const FIRST_PAGE = [
  makeMovie({ id: 'm-1', title: 'Arrival' }),
  makeMovie({ id: 'm-2', title: 'Dune' }),
]
const SECOND_PAGE = [makeMovie({ id: 'm-3', title: 'Sicario' })]
const ALL_MOVIES = [...FIRST_PAGE, ...SECOND_PAGE]

function renderBrowse(initialPath = '/browse?tab=movies') {
  const movieRequests: ListMoviesRequest[] = []
  const seriesRequests: ListSeriesRequest[] = []
  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      listMovies: (req) => {
        movieRequests.push(req)
        if (req.query) {
          return create(ListMoviesResponseSchema, {
            movies: ALL_MOVIES.filter((movie) =>
              movie.title.toLowerCase().includes(req.query.toLowerCase()),
            ),
          })
        }
        return req.pageToken === 'page-2'
          ? create(ListMoviesResponseSchema, { movies: SECOND_PAGE })
          : create(ListMoviesResponseSchema, {
              movies: FIRST_PAGE,
              nextPageToken: 'page-2',
            })
      },
      listSeries: (req) => {
        seriesRequests.push(req)
        return create(ListSeriesResponseSchema, {
          series: req.query
            ? []
            : [makeSeries({ id: 's-1', title: 'The Bear' })],
        })
      },
    },
  })
  return { ...rendered, movieRequests, seriesRequests }
}

describe('Browse page (/browse)', () => {
  it('loads the next page when the viewer scrolls to the end', async () => {
    const { movieRequests } = renderBrowse()

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Movies' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('link', { name: 'Play Dune' }),
    ).toHaveAttribute('href', '/watch/movie/m-2')
    expect(
      screen.queryByRole('link', { name: 'Play Sicario' }),
    ).not.toBeInTheDocument()

    scrollObservedIntoView()

    expect(
      await screen.findByRole('link', { name: 'Play Sicario' }),
    ).toBeInTheDocument()
    expect(movieRequests.map((req) => req.pageToken)).toEqual(['', 'page-2'])
    expect(screen.getAllByRole('link', { name: /^Play / })).toHaveLength(3)
  })

  it('shows series on the Series tab, linking to each series page', async () => {
    renderBrowse('/browse?tab=series')

    expect(
      await screen.findByRole('link', { name: 'The Bear' }),
    ).toHaveAttribute('href', '/series/s-1')
  })

  it('searches from the top bar and shows only matching titles', async () => {
    const { movieRequests, history } = renderBrowse('/')

    fireEvent.click(await screen.findByRole('button', { name: 'Search' }))
    const field = await screen.findByRole('searchbox', {
      name: 'Search titles',
    })
    fireEvent.change(field, { target: { value: 'dun' } })

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Results for “dun”',
      }),
    ).toBeInTheDocument()
    expect(history.location.pathname).toBe('/browse')
    expect(
      await screen.findByRole('link', { name: 'Play Dune' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Play Arrival' }),
    ).not.toBeInTheDocument()
    expect(movieRequests.at(-1)?.query).toBe('dun')

    // Switching tabs keeps the search.
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Browse' })).getByRole(
        'link',
        { name: 'Series' },
      ),
    )
    expect(await screen.findByText('No series match “dun”')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Search all titles' }),
    ).toHaveAttribute('href', '/discover?q=dun')
  })

  it('returns to the full grid when the search is cleared', async () => {
    renderBrowse('/browse?tab=movies&q=dun')

    const field = await screen.findByRole('searchbox', {
      name: 'Search titles',
    })
    expect(field).toHaveValue('dun')
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Movies' }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(
        screen.getByRole('link', { name: 'Play Arrival' }),
      ).toBeInTheDocument(),
    )
  })
})
