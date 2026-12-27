import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  GetMyListIdsResponseSchema,
  PersonSchema,
  SearchItemSchema,
  SearchTitlesResponseSchema,
  type SearchItem,
  type SearchTitlesRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CheckRequestableResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
import { outsideTitle } from '#test/support/cinema-title'
import { renderCinema } from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const PERSON_ID = '5f1c2a9e-0b7d-4c3a-8e21-9a4d6b7c8d01'

const DUNE = makeMovie({ id: 'm-1', tmdbId: 438631, title: 'Dune' })
const PROPHECY = makeSeries({
  id: 's-1',
  tmdbId: 90228,
  title: 'Dune: Prophecy',
  available: false,
})
const PART_TWO = create(CatalogSearchResultSchema, {
  tmdbId: 693134,
  kind: CatalogKind.MOVIE,
  title: 'Dune: Part Two',
  releaseYear: 2024,
})
const DUNE_1984 = create(CatalogSearchResultSchema, {
  tmdbId: 841,
  kind: CatalogKind.MOVIE,
  title: 'Dune (1984)',
  releaseYear: 1984,
})

function item(init: MessageInitShape<typeof SearchItemSchema>['item']) {
  return create(SearchItemSchema, { item: init })
}

// In the server's order: a library movie at its TMDB place, an outside movie, an evicted series,
// then an outside movie that cannot be requested.
const DUNE_ITEMS: SearchItem[] = [
  item({ case: 'movie', value: DUNE }),
  item({ case: 'outsideTitle', value: PART_TWO }),
  item({ case: 'series', value: PROPHECY }),
  item({ case: 'outsideTitle', value: DUNE_1984 }),
]

type Answer = MessageInitShape<typeof SearchTitlesResponseSchema>

function renderSearch(
  initialPath: string,
  answer: (req: SearchTitlesRequest) => Answer = () => ({ items: DUNE_ITEMS }),
) {
  const searches: SearchTitlesRequest[] = []
  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      searchTitles: (req) => {
        searches.push(req)
        return create(SearchTitlesResponseSchema, answer(req))
      },
      getMyListIds: () => create(GetMyListIdsResponseSchema),
      getTitle: () =>
        outsideTitle(CatalogKind.MOVIE, PART_TWO.tmdbId, {
          title: 'Dune: Part Two',
        }),
    },
    sourcesHandlers: {
      checkRequestable: (req) => {
        const target = req.target?.target
        return create(CheckRequestableResponseSchema, {
          requestable:
            target?.case === 'tmdbMovieId' && target.value === PART_TWO.tmdbId,
        })
      },
    },
  })
  return { ...rendered, searches }
}

function cardNames() {
  const grid = screen.getByRole('link', { name: 'Dune' }).closest('ul')!
  return within(grid)
    .getAllByRole('listitem')
    .map(
      (listItem) =>
        within(listItem).getAllByRole('link')[0]?.getAttribute('aria-label') ??
        '',
    )
}

describe('Search page (/search)', () => {
  it('searches from the top bar from 2 characters and shows one mixed grid', async () => {
    const { history, searches } = renderSearch('/')

    fireEvent.click(await screen.findByRole('button', { name: 'Search' }))
    const field = await screen.findByRole('searchbox', {
      name: 'Search titles',
    })
    fireEvent.change(field, { target: { value: 'd' } })
    // Longer than the debounce, so a 1-character query had its chance to search.
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)))
    expect(history.location.pathname).toBe('/')
    expect(searches).toHaveLength(0)

    fireEvent.change(field, { target: { value: 'dune' } })
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Results for “dune”',
      }),
    ).toBeInTheDocument()
    expect(history.location.pathname).toBe('/search')
    expect(history.location.search).toBe('?q=dune')
    expect(searches.at(-1)).toMatchObject({
      query: 'dune',
      kind: CatalogKind.UNSPECIFIED,
    })

    await waitFor(() =>
      expect(cardNames()).toEqual([
        'Dune',
        'Dune: Part Two',
        'Dune: Prophecy, not available',
        'Dune (1984), not available',
      ]),
    )
    expect(screen.getByRole('link', { name: 'Dune' })).toHaveAttribute(
      'href',
      '/movie/m-1',
    )
    expect(
      screen.getByRole('link', { name: 'Dune: Part Two' }),
    ).toHaveAttribute('href', '/title/movie/693134')
    expect(
      screen.getByRole('link', { name: 'Dune: Prophecy, not available' }),
    ).toHaveAttribute('href', '/series/s-1')
    expect(
      screen.getByRole('link', { name: 'Dune (1984), not available' }),
    ).toHaveAttribute('href', '/title/movie/841')
    // Only outside cards carry the badge.
    expect(screen.getAllByText('Not in library')).toHaveLength(2)
    expect(
      screen.getByRole('button', { name: 'My List: Dune: Part Two' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText("Titles outside the library couldn't be loaded."),
    ).not.toBeInTheDocument()
  })

  it('keeps the type in the URL, leaving it out for All', async () => {
    const { history, searches } = renderSearch('/search?q=dune')

    fireEvent.click(await screen.findByRole('link', { name: 'Movies' }))
    await waitFor(() =>
      expect(history.location.search).toBe('?q=dune&type=movies'),
    )
    await waitFor(() =>
      expect(searches.at(-1)).toMatchObject({
        query: 'dune',
        kind: CatalogKind.MOVIE,
      }),
    )
    expect(screen.getByRole('link', { name: 'Movies' })).toHaveAttribute(
      'aria-current',
      'page',
    )

    fireEvent.click(screen.getByRole('link', { name: 'All' }))
    await waitFor(() => expect(history.location.search).toBe('?q=dune'))
  })

  it('reads a numeric query back from the URL after a reload', async () => {
    const { searches } = renderSearch('/search?q=1984')

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Results for “1984”',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('searchbox', { name: 'Search titles' }),
    ).toHaveValue('1984')
    await waitFor(() => expect(searches.at(-1)?.query).toBe('1984'))
  })

  it('does not search a 1-character query from the URL', async () => {
    const { searches } = renderSearch('/search?q=d')

    expect(
      await screen.findByText('Search for a movie or series'),
    ).toBeInTheDocument()
    expect(searches).toHaveLength(0)
  })

  it('counts one emoji as one character', async () => {
    const { searches } = renderSearch('/search?q=%F0%9F%8E%AC')

    expect(
      await screen.findByText('Search for a movie or series'),
    ).toBeInTheDocument()
    expect(searches).toHaveLength(0)
  })

  it('shows the prompt with the field open, and again after emptying the field', async () => {
    const { history } = renderSearch('/search')

    expect(
      await screen.findByText('Search for a movie or series'),
    ).toBeInTheDocument()
    const field = screen.getByRole('searchbox', { name: 'Search titles' })
    fireEvent.change(field, { target: { value: 'dune' } })
    await screen.findByRole('link', { name: 'Dune' })

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(
      await screen.findByText('Search for a movie or series'),
    ).toBeInTheDocument()
    expect(history.location.search).toBe('')
    expect(
      screen.getByRole('searchbox', { name: 'Search titles' }),
    ).toBeInTheDocument()
  })

  it('keeps the field open on the Search page when Escape clears it', async () => {
    const { history } = renderSearch('/search?q=dune')

    const field = await screen.findByRole('searchbox', {
      name: 'Search titles',
    })
    fireEvent.keyDown(field, { key: 'Escape' })

    expect(
      await screen.findByText('Search for a movie or series'),
    ).toBeInTheDocument()
    expect(history.location.search).toBe('')
    expect(
      screen.getByRole('searchbox', { name: 'Search titles' }),
    ).toHaveValue('')
  })

  it('drops a 1-character draft when the viewer moves to another page', async () => {
    renderSearch('/')

    fireEvent.click(await screen.findByRole('button', { name: 'Search' }))
    const field = await screen.findByRole('searchbox', {
      name: 'Search titles',
    })
    fireEvent.change(field, { target: { value: 'd' } })
    // A real click on the link takes focus from the field first.
    act(() => field.blur())
    fireEvent.click(screen.getAllByRole('link', { name: 'My List' })[0]!)

    await waitFor(() =>
      expect(
        screen.queryByRole('searchbox', { name: 'Search titles' }),
      ).not.toBeInTheDocument(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(
      await screen.findByRole('searchbox', { name: 'Search titles' }),
    ).toHaveValue('')
  })

  it('says when nothing matches', async () => {
    renderSearch('/search?q=zzz', () => ({ items: [] }))

    expect(await screen.findByText('Nothing matches “zzz”')).toBeInTheDocument()
    expect(
      screen.getByText('Check the spelling, or try a different title.'),
    ).toBeInTheDocument()
  })

  it('shows library results and a line when outside titles are missing', async () => {
    renderSearch('/search?q=dune', () => ({
      items: [item({ case: 'movie', value: DUNE })],
      outsideTitlesMissing: true,
    }))

    expect(
      await screen.findByRole('link', { name: 'Dune' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText("Titles outside the library couldn't be loaded."),
    ).toBeInTheDocument()
  })

  it('links to the person in Browse only when the cap is hit and one person matched', async () => {
    const person = create(PersonSchema, { id: PERSON_ID, name: 'Amy Adams' })
    renderSearch('/search?q=amy&type=movies', () => ({
      items: [item({ case: 'movie', value: DUNE })],
      person,
      moreLibraryTitles: true,
    }))

    expect(
      await screen.findByRole('link', { name: 'See all in Browse' }),
    ).toHaveAttribute('href', `/browse?person=${PERSON_ID}&type=movies`)
  })

  it.each([
    ['the cap is not hit', { moreLibraryTitles: false, withPerson: true }],
    [
      'no single person matched',
      { moreLibraryTitles: true, withPerson: false },
    ],
  ])(
    'has no See all link when %s',
    async (_, { moreLibraryTitles, withPerson }) => {
      renderSearch('/search?q=amy', () => ({
        items: [item({ case: 'movie', value: DUNE })],
        moreLibraryTitles,
        ...(withPerson
          ? { person: create(PersonSchema, { id: PERSON_ID, name: 'Amy' }) }
          : {}),
      }))

      await screen.findByRole('link', { name: 'Dune' })
      expect(
        screen.queryByRole('link', { name: 'See all in Browse' }),
      ).not.toBeInTheDocument()
    },
  )

  it('returns to the same results with Back, and starts clean on other pages', async () => {
    const { history } = renderSearch('/search?q=dune')

    fireEvent.click(await screen.findByRole('link', { name: 'Dune: Part Two' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dune: Part Two' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('searchbox', { name: 'Search titles' }),
    ).not.toBeInTheDocument()

    act(() => history.back())
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Results for “dune”',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('searchbox', { name: 'Search titles' }),
    ).toHaveValue('dune')
    expect(
      screen.getByRole('link', { name: 'Dune: Part Two' }),
    ).toBeInTheDocument()
  })
})
