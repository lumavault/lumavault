import { create } from '@bufbuild/protobuf'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  GetMovieResponseSchema,
  SearchCatalogResponseSchema,
  type SearchCatalogRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  ListCatalogSeasonsResponseSchema,
  RequestStatus,
  type CheckRequestableRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { makeMovie } from '#test/support/cinema-catalog'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const IN_LIBRARY = create(CatalogSearchResultSchema, {
  tmdbId: 438631,
  kind: CatalogKind.MOVIE,
  title: 'Dune',
  releaseYear: 2021,
  inLibrary: true,
  libraryId: 'm-1',
})
const REQUESTABLE = create(CatalogSearchResultSchema, {
  tmdbId: 693134,
  kind: CatalogKind.MOVIE,
  title: 'Dune: Part Two',
  overview: 'Paul unites with the Fremen.',
  releaseYear: 2024,
  posterUrl: '/api/cinema/images/dune2/poster',
  backdropUrl: '/api/cinema/images/dune2/backdrop',
})
const UNAVAILABLE = create(CatalogSearchResultSchema, {
  tmdbId: 841,
  kind: CatalogKind.MOVIE,
  title: 'Dune (1984)',
  releaseYear: 1984,
})
const SERIES = create(CatalogSearchResultSchema, {
  tmdbId: 90228,
  kind: CatalogKind.SERIES,
  title: 'Dune: Prophecy',
  overview: 'The Sisterhood rises.',
  releaseYear: 2024,
})
const RESULTS = [IN_LIBRARY, REQUESTABLE, UNAVAILABLE, SERIES]

const FORBIDDEN_WORDS =
  /torrent|magnet|add-?on|source|seeder|stream link|https?:\/\//i

function renderDiscover(initialPath = '/discover') {
  const searches: SearchCatalogRequest[] = []
  const checks: CheckRequestableRequest[] = []
  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      searchCatalog: (req) => {
        searches.push(req)
        return create(SearchCatalogResponseSchema, {
          results: RESULTS.filter((result) =>
            result.title.toLowerCase().includes(req.query.toLowerCase()),
          ),
        })
      },
      getMovie: (req) =>
        create(GetMovieResponseSchema, {
          movie: makeMovie({ id: req.movieId, title: 'Dune' }),
        }),
    },
    sourcesHandlers: {
      checkRequestable: (req) => {
        checks.push(req)
        const target = req.target?.target
        return create(CheckRequestableResponseSchema, {
          requestable:
            target?.case === 'tmdbMovieId' &&
            target.value === REQUESTABLE.tmdbId,
        })
      },
      getRequestStatuses: (req) =>
        create(GetRequestStatusesResponseSchema, {
          titles: req.targets.map((target) => ({
            target,
            status: RequestStatus.NOT_REQUESTED,
          })),
        }),
      listCatalogSeasons: () => create(ListCatalogSeasonsResponseSchema),
    },
  })
  return { ...rendered, searches, checks }
}

describe('Discover page (/discover)', () => {
  it('is linked from the top bar and starts with an empty search', async () => {
    renderDiscover('/')

    fireEvent.click(await screen.findByRole('link', { name: 'Discover' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Discover' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Find something new')).toBeInTheDocument()
  })

  it('searches every title and marks library and unavailable titles', async () => {
    const { searches, checks, history } = renderDiscover()

    fireEvent.change(
      await screen.findByRole('searchbox', { name: 'Search all titles' }),
      { target: { value: 'dune' } },
    )

    expect(await screen.findByRole('link', { name: 'Dune' })).toHaveAttribute(
      'href',
      '/movie/m-1',
    )
    expect(history.location.search).toContain('q=dune')
    expect(searches.at(-1)?.query).toBe('dune')

    expect(
      screen.getByRole('link', { name: 'Dune: Part Two' }),
    ).toHaveAttribute('href', '/discover/movie/693134?q=dune')
    expect(
      await screen.findByRole('link', { name: 'Dune (1984), not available' }),
    ).toHaveAttribute('data-requestable', 'no')
    expect(
      screen.getByRole('link', { name: 'Dune: Prophecy' }),
    ).toHaveAttribute('href', '/discover/series/90228?q=dune')

    // Library titles and series are never checked.
    await waitFor(() => expect(checks).toHaveLength(2))
    expect(screen.getByText('In library')).toBeInTheDocument()
    expect(screen.getAllByText('Not in library')).toHaveLength(3)
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
  })

  it('opens a title that can be requested', async () => {
    renderDiscover('/discover?q=dune')

    fireEvent.click(await screen.findByRole('link', { name: 'Dune: Part Two' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dune: Part Two' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Paul unites with the Fremen.')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Dune: Part Two' })).toHaveAttribute(
      'src',
      '/api/cinema/images/dune2/poster',
    )
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Can be requested',
    )
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'When ready' })).toBeEnabled(),
    )
    expect(screen.getByRole('button', { name: 'Play now' })).toBeEnabled()
    expect(
      screen.getByRole('link', { name: 'Back to results' }),
    ).toHaveAttribute('href', '/discover?q=dune')
    expect(document.body.textContent).not.toMatch(FORBIDDEN_WORDS)
  })

  it('says when a title cannot be requested', async () => {
    renderDiscover('/discover?q=1984')

    fireEvent.click(
      await screen.findByRole('link', { name: 'Dune (1984), not available' }),
    )

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Not available to request right now',
    )
    expect(screen.getByRole('button', { name: 'When ready' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Play now' })).toBeDisabled()
  })

  it('shows a series without checking it', async () => {
    const { checks } = renderDiscover('/discover?q=prophecy')

    fireEvent.click(await screen.findByRole('link', { name: 'Dune: Prophecy' }))

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dune: Prophecy' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(checks).toHaveLength(0)
  })

  it('asks for a new search when the title was not searched in this visit', async () => {
    renderDiscover('/discover/movie/693134?q=dune')

    expect(
      await screen.findByText('Search again to see this title'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Go to Discover' }),
    ).toHaveAttribute('href', '/discover?q=dune')
  })
})
