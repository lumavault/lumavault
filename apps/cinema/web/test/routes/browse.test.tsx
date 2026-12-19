import { create } from '@bufbuild/protobuf'
import {
  CatalogKind,
  ListTitlesResponseSchema,
  type ListTitlesRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
  makeMovie,
  makeSeries,
  movieItem,
  seriesItem,
} from '#test/support/cinema-catalog'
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
  const requests: ListTitlesRequest[] = []
  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      listTitles: (req) => {
        requests.push(req)
        if (req.kind === CatalogKind.SERIES) {
          return create(ListTitlesResponseSchema, {
            items: req.query
              ? []
              : [seriesItem(makeSeries({ id: 's-1', title: 'The Bear' }))],
          })
        }
        if (req.query) {
          return create(ListTitlesResponseSchema, {
            items: ALL_MOVIES.filter((movie) =>
              movie.title.toLowerCase().includes(req.query.toLowerCase()),
            ).map(movieItem),
          })
        }
        return req.pageToken === 'page-2'
          ? create(ListTitlesResponseSchema, {
              items: SECOND_PAGE.map(movieItem),
            })
          : create(ListTitlesResponseSchema, {
              items: FIRST_PAGE.map(movieItem),
              nextPageToken: 'page-2',
            })
      },
    },
  })
  const movieRequests = () =>
    requests.filter((req) => req.kind === CatalogKind.MOVIE)
  return { ...rendered, requests, movieRequests }
}

describe('Browse page (/browse)', () => {
  it('loads the next page when the viewer scrolls to the end', async () => {
    const { movieRequests } = renderBrowse()

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Movies' }),
    ).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Dune' })).toHaveAttribute(
      'href',
      '/movie/m-2',
    )
    expect(
      screen.queryByRole('link', { name: 'Sicario' }),
    ).not.toBeInTheDocument()

    scrollObservedIntoView()

    expect(
      await screen.findByRole('link', { name: 'Sicario' }),
    ).toBeInTheDocument()
    expect(movieRequests().map((req) => req.pageToken)).toEqual(['', 'page-2'])
    expect(
      screen
        .getAllByRole('link')
        .filter((link) => link.getAttribute('href')?.startsWith('/movie/')),
    ).toHaveLength(3)
  })

  it('shows series on the Series tab, linking to each series page', async () => {
    const { requests } = renderBrowse('/browse?tab=series')

    expect(
      await screen.findByRole('link', { name: 'The Bear' }),
    ).toHaveAttribute('href', '/series/s-1')
    expect(requests.every((req) => req.kind === CatalogKind.SERIES)).toBe(true)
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
      await screen.findByRole('link', { name: 'Dune' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Arrival' }),
    ).not.toBeInTheDocument()
    expect(movieRequests().at(-1)?.query).toBe('dun')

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
      expect(screen.getByRole('link', { name: 'Arrival' })).toBeInTheDocument(),
    )
  })
})
