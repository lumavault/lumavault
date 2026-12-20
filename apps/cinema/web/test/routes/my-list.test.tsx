import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  GetMyListIdsResponseSchema,
  ListMyListResponseSchema,
  MyListItemSchema,
  RemoveFromMyListResponseSchema,
  type ListMyListRequest,
  type Movie,
  type MyListItem,
  type SeriesSummary,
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

function movieItem(movie: Movie): MyListItem {
  return create(MyListItemSchema, { item: { case: 'movie', value: movie } })
}

function seriesItem(series: SeriesSummary): MyListItem {
  return create(MyListItemSchema, { item: { case: 'series', value: series } })
}

function outsideItem(
  kind: CatalogKind,
  tmdbId: number,
  init: { title?: string; releaseYear?: number; posterUrl?: string } = {},
): MyListItem {
  return create(MyListItemSchema, {
    item: {
      case: 'outsideTitle',
      value: create(CatalogSearchResultSchema, { kind, tmdbId, ...init }),
    },
  })
}

// The Bear shares Arrival's TMDB number, so removing one must keep the other.
const ARRIVAL = movieItem(makeMovie({ id: 'm-1', tmdbId: 7, title: 'Arrival' }))
const BEAR = seriesItem(makeSeries({ id: 's-1', tmdbId: 7, title: 'The Bear' }))
const DUNE = movieItem(makeMovie({ id: 'm-2', tmdbId: 8, title: 'Dune' }))

function itemKind({ item }: MyListItem) {
  if (item.case === 'movie') {
    return CatalogKind.MOVIE
  }
  if (item.case === 'series') {
    return CatalogKind.SERIES
  }
  return item.value?.kind
}

function savedIds(items: MyListItem[], kind: CatalogKind) {
  return items.flatMap((entry) =>
    itemKind(entry) === kind ? [entry.item.value!.tmdbId] : [],
  )
}

// Serves a saved list in pages of two, newest save first, and removes titles the viewer unsaves.
function renderMyList(
  saved = [ARRIVAL, BEAR, DUNE],
  { failPageTwo = false } = {},
) {
  let items = [...saved]
  let pageTwoFails = failPageTwo
  const requests: ListMyListRequest[] = []
  const rendered = renderCinema({
    initialPath: '/my-list',
    cinemaHandlers: {
      listMyList: (req) => {
        requests.push(req)
        if (req.pageToken && pageTwoFails) {
          pageTwoFails = false
          // A code the query client does not retry, so the failure reaches the grid.
          throw new ConnectError('down', Code.FailedPrecondition)
        }
        const start = req.pageToken ? Number(req.pageToken) : 0
        const end = start + 2
        return create(ListMyListResponseSchema, {
          items: items.slice(start, end),
          nextPageToken: end < items.length ? String(end) : '',
        })
      },
      getMyListIds: () =>
        create(GetMyListIdsResponseSchema, {
          movieTmdbIds: savedIds(items, CatalogKind.MOVIE),
          seriesTmdbIds: savedIds(items, CatalogKind.SERIES),
        }),
      removeFromMyList: (req) => {
        items = items.filter(
          (entry) =>
            itemKind(entry) !== req.title?.kind ||
            entry.item.value?.tmdbId !== req.title?.tmdbId,
        )
        return create(RemoveFromMyListResponseSchema)
      },
    },
  })
  return { ...rendered, requests }
}

function cardLinks() {
  return within(screen.getByRole('list')).getAllByRole('link')
}

describe('My List page (/my-list)', () => {
  it('shows saved titles newest first and loads more on scroll', async () => {
    const { requests } = renderMyList()

    expect(
      await screen.findByRole('heading', { level: 1, name: 'My List' }),
    ).toBeInTheDocument()
    await screen.findByRole('link', { name: 'Arrival' })
    expect(cardLinks().map((link) => link.getAttribute('aria-label'))).toEqual([
      'Arrival',
      'The Bear',
    ])

    scrollObservedIntoView()

    expect(await screen.findByRole('link', { name: 'Dune' })).toHaveAttribute(
      'href',
      '/movie/m-2',
    )
    expect(cardLinks()).toHaveLength(3)
    expect(requests.map((req) => req.pageToken)).toEqual(['', '2'])
    expect(
      screen.getByRole('button', { name: 'My List: The Bear' }),
    ).toBeInTheDocument()
  })

  it('keeps the loaded titles and offers Load more when a page fails', async () => {
    renderMyList(undefined, { failPageTwo: true })

    await screen.findByRole('link', { name: 'Arrival' })
    scrollObservedIntoView()

    const loadMore = await screen.findByRole('button', { name: 'Load more' })
    expect(screen.getByRole('link', { name: 'Arrival' })).toBeInTheDocument()
    fireEvent.click(loadMore)

    expect(
      await screen.findByRole('link', { name: 'Dune' }),
    ).toBeInTheDocument()
  })

  it('dims titles that are not available and opens their title page', async () => {
    renderMyList([
      movieItem(
        makeMovie({ id: 'm-9', tmdbId: 9, title: 'Heat', available: false }),
      ),
      seriesItem(
        makeSeries({ id: 's-9', tmdbId: 10, title: 'Lost', available: false }),
      ),
    ])

    expect(
      await screen.findByRole('link', { name: 'Heat, not available' }),
    ).toHaveAttribute('href', '/movie/m-9')
    expect(
      screen.getByRole('link', { name: 'Lost, not available' }),
    ).toHaveAttribute('href', '/series/s-9')
    expect(screen.getAllByText('Not available')).toHaveLength(2)
  })

  it('takes a removed title off the grid', async () => {
    renderMyList()

    const button = await screen.findByRole('button', {
      name: 'My List: Arrival',
    })
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(button)

    await waitFor(() =>
      expect(
        screen.queryByRole('link', { name: 'Arrival' }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('link', { name: 'The Bear' })).toBeInTheDocument()
  })

  it('shows an outside save with poster, title and year and opens its title page', async () => {
    renderMyList([
      outsideItem(CatalogKind.SERIES, 42, {
        title: 'Severance',
        releaseYear: 2022,
        posterUrl: 'https://art.test/severance.jpg',
      }),
    ])

    const link = await screen.findByRole('link', { name: 'Severance' })
    expect(link).toHaveAttribute('href', '/title/series/42')
    expect(
      within(link).getByRole('img', { name: 'Severance' }),
    ).toHaveAttribute('src', 'https://art.test/severance.jpg')
    expect(within(link).getByText('2022')).toBeInTheDocument()
  })

  it('takes a removed outside save off the grid', async () => {
    renderMyList([outsideItem(CatalogKind.MOVIE, 5, { title: 'Heat' }), DUNE])

    const button = await screen.findByRole('button', { name: 'My List: Heat' })
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(button)

    await waitFor(() =>
      expect(
        screen.queryByRole('link', { name: 'Heat' }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('link', { name: 'Dune' })).toBeInTheDocument()
  })

  it('shows a title-only save that can be removed', async () => {
    renderMyList([outsideItem(CatalogKind.MOVIE, 77)])

    const link = await screen.findByRole('link', { name: 'Unknown title' })
    expect(link).toHaveAttribute('href', '/title/movie/77')
    const button = screen.getByRole('button', {
      name: 'My List: Unknown title',
    })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)

    await waitFor(() =>
      expect(
        screen.queryByRole('link', { name: 'Unknown title' }),
      ).not.toBeInTheDocument(),
    )
  })

  it('keeps an outside movie and series with one TMDB number as two cards', async () => {
    renderMyList([
      outsideItem(CatalogKind.MOVIE, 7, { title: 'Arrival' }),
      outsideItem(CatalogKind.SERIES, 7, { title: 'The Bear' }),
    ])

    expect(
      await screen.findByRole('link', { name: 'Arrival' }),
    ).toHaveAttribute('href', '/title/movie/7')
    expect(screen.getByRole('link', { name: 'The Bear' })).toHaveAttribute(
      'href',
      '/title/series/7',
    )
    expect(cardLinks()).toHaveLength(2)
  })

  it('points to Browse when nothing is saved', async () => {
    renderMyList([])

    expect(await screen.findByText('Nothing saved yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Browse titles' })).toHaveAttribute(
      'href',
      '/browse',
    )
  })

  it('is linked from the top bar and the mobile menu, after Browse and before Discover', async () => {
    renderMyList()

    const nav = await screen.findByRole('navigation', { name: 'Main' })
    const navLinks = within(nav)
      .getAllByRole('link')
      .map((link) => link.textContent)
    expect(navLinks.slice(1, 4)).toEqual(['Browse', 'My List', 'Discover'])
    const navLink = within(nav).getByRole('link', { name: 'My List' })
    expect(navLink).toHaveAttribute('href', '/my-list')
    await waitFor(() =>
      expect(navLink).toHaveAttribute('data-status', 'active'),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Navigation menu' }))
    const items = (await screen.findAllByRole('menuitem')).map(
      (item) => item.textContent,
    )
    expect(items.slice(1, 4)).toEqual(['Browse', 'My List', 'Discover'])
    expect(screen.getByRole('menuitem', { name: 'My List' })).toHaveAttribute(
      'href',
      '/my-list',
    )
  })
})
