import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  AddToMyListResponseSchema,
  CatalogItemSchema,
  CatalogKind,
  CrewRole,
  GenreSchema,
  GetMyListIdsResponseSchema,
  ListGenresResponseSchema,
  ListTitlesResponseSchema,
  PersonSchema,
  TitleSort,
  type AddToMyListRequest,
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
  makeMovie({ id: 'm-1', tmdbId: 11, title: 'Arrival' }),
  makeMovie({ id: 'm-2', title: 'Dune' }),
]
const SECOND_PAGE = [makeMovie({ id: 'm-3', title: 'Sicario' })]
const BEAR = makeSeries({ id: 's-1', tmdbId: 11, title: 'The Bear' })

const GENRES = [
  create(GenreSchema, { id: 'g-drama', name: 'Drama' }),
  create(GenreSchema, { id: 'g-scifi', name: 'Science Fiction' }),
]

const PERSON_ID = '5f1c2a9e-0b7d-4c3a-8e21-9a4d6b7c8d01'

function renderBrowse(initialPath = '/browse', genresFail = false) {
  const requests: ListTitlesRequest[] = []
  const added: AddToMyListRequest[] = []
  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      getMyListIds: () =>
        create(GetMyListIdsResponseSchema, { movieTmdbIds: [11] }),
      addToMyList: (req) => {
        added.push(req)
        return create(AddToMyListResponseSchema)
      },
      listGenres: () => {
        if (genresFail) {
          throw new ConnectError('down', Code.Unavailable)
        }
        return create(ListGenresResponseSchema, { genres: GENRES })
      },
      listTitles: (req) => {
        requests.push(req)
        if (req.personId === PERSON_ID) {
          return create(ListTitlesResponseSchema, {
            items: [
              create(CatalogItemSchema, {
                item: { case: 'movie', value: FIRST_PAGE[0]! },
                personCredit: {
                  cast: true,
                  character: 'Louise Banks',
                  crewRoles: [CrewRole.DIRECTOR],
                },
              }),
              create(CatalogItemSchema, {
                item: { case: 'series', value: BEAR },
                personCredit: { cast: true },
              }),
            ],
            person: create(PersonSchema, { id: PERSON_ID, name: 'Amy Adams' }),
          })
        }
        // Drama holds only the series, so Drama plus Movies is empty.
        if (req.genreId === 'g-drama') {
          return create(ListTitlesResponseSchema, {
            items: req.kind === CatalogKind.MOVIE ? [] : [seriesItem(BEAR)],
          })
        }
        if (req.kind === CatalogKind.SERIES) {
          return create(ListTitlesResponseSchema, {
            items: [seriesItem(BEAR)],
          })
        }
        if (req.pageToken === 'page-2') {
          return create(ListTitlesResponseSchema, {
            items: SECOND_PAGE.map(movieItem),
          })
        }
        return create(ListTitlesResponseSchema, {
          items: [...FIRST_PAGE.map(movieItem), seriesItem(BEAR)],
          nextPageToken: 'page-2',
        })
      },
    },
  })
  return { ...rendered, requests, added }
}

// Base UI selects an option on the full pointer sequence, not on click alone.
async function pick(combobox: HTMLElement, option: string) {
  fireEvent.click(combobox)
  const item = await screen.findByRole('option', { name: option })
  fireEvent.pointerDown(item)
  fireEvent.mouseDown(item)
  fireEvent.pointerUp(item)
  fireEvent.click(item)
}

describe('Browse page (/browse)', () => {
  it('lists movies and series together, newest first, and loads the next page on scroll', async () => {
    const { requests } = renderBrowse()

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Browse' }),
    ).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Dune' })).toHaveAttribute(
      'href',
      '/movie/m-2',
    )
    expect(screen.getByRole('link', { name: 'The Bear' })).toHaveAttribute(
      'href',
      '/series/s-1',
    )
    expect(requests[0]).toMatchObject({
      kind: CatalogKind.UNSPECIFIED,
      genreId: '',
      sort: TitleSort.RECENTLY_ADDED,
    })
    expect(
      screen.queryByRole('link', { name: 'Sicario' }),
    ).not.toBeInTheDocument()

    scrollObservedIntoView()

    expect(
      await screen.findByRole('link', { name: 'Sicario' }),
    ).toBeInTheDocument()
    expect(requests.map((req) => req.pageToken)).toEqual(['', 'page-2'])
  })

  it('puts a My List button on every card that saves by type and TMDB number', async () => {
    const { added } = renderBrowse()

    const arrival = await screen.findByRole('button', {
      name: 'My List: Arrival',
    })
    await waitFor(() => expect(arrival).toHaveAttribute('aria-pressed', 'true'))
    const bear = screen.getByRole('button', { name: 'My List: The Bear' })
    await waitFor(() => expect(bear).toBeEnabled())
    expect(bear).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getAllByRole('button', { name: /^My List: / })).toHaveLength(
      3,
    )

    fireEvent.click(bear)

    await waitFor(() => expect(added).toHaveLength(1))
    expect(added[0]?.title).toMatchObject({
      kind: CatalogKind.SERIES,
      tmdbId: 11,
    })
  })

  it('keeps type, genre and sort in the URL and reads them back after a reload', async () => {
    const { history, requests } = renderBrowse()

    await screen.findByRole('link', { name: 'Dune' })
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Type' })).getByRole(
        'link',
        { name: 'Series' },
      ),
    )
    await waitFor(() => expect(history.location.search).toBe('?type=series'))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Series' }),
    ).toBeInTheDocument()
    expect(requests.at(-1)?.kind).toBe(CatalogKind.SERIES)

    await pick(
      await screen.findByRole('combobox', { name: 'Genre' }),
      'Science Fiction',
    )
    await pick(screen.getByRole('combobox', { name: 'Sort by' }), 'Score')
    await waitFor(() =>
      expect(history.location.search).toBe(
        '?type=series&genre=g-scifi&sort=score',
      ),
    )
    expect(requests.at(-1)).toMatchObject({
      kind: CatalogKind.SERIES,
      genreId: 'g-scifi',
      sort: TitleSort.SCORE,
    })
  })

  it('restores the controls from the URL', async () => {
    const { requests } = renderBrowse(
      '/browse?type=movies&genre=g-scifi&sort=year',
    )

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Genre' })).toHaveTextContent(
        'Science Fiction',
      ),
    )
    expect(screen.getByRole('combobox', { name: 'Sort by' })).toHaveTextContent(
      'Year',
    )
    expect(
      within(screen.getByRole('navigation', { name: 'Type' })).getByRole(
        'link',
        { name: 'Movies' },
      ),
    ).toHaveAttribute('aria-current', 'page')
    await screen.findByRole('link', { name: 'Dune' })
    expect(requests.at(-1)).toMatchObject({
      kind: CatalogKind.MOVIE,
      genreId: 'g-scifi',
      sort: TitleSort.YEAR,
    })
  })

  it('drops a genre the library does not have, without asking for it', async () => {
    const { history, requests } = renderBrowse('/browse?genre=nope&sort=title')

    await screen.findByRole('link', { name: 'Dune' })
    expect(history.location.search).toBe('?sort=title')
    expect(requests.every((req) => req.genreId === '')).toBe(true)
  })

  it('names the person in a chip and clears the filter in one click', async () => {
    const { history, requests } = renderBrowse(
      `/browse?person=${PERSON_ID}&sort=title`,
    )

    const chip = await screen.findByRole('button', {
      name: 'Clear filter: Amy Adams',
    })
    expect(chip).toHaveTextContent('Amy Adams')
    expect(requests[0]?.personId).toBe(PERSON_ID)
    expect(screen.queryByRole('link', { name: 'Dune' })).toBeNull()

    fireEvent.click(chip)

    expect(
      await screen.findByRole('link', { name: 'Dune' }),
    ).toBeInTheDocument()
    expect(history.location.search).toBe('?sort=title')
    expect(screen.queryByRole('button', { name: /Clear filter/ })).toBeNull()
  })

  it('shows what the person did under each title, only in the person view', async () => {
    renderBrowse(`/browse?person=${PERSON_ID}&sort=title`)

    expect(
      await screen.findByText('as Louise Banks · Director'),
    ).toBeInTheDocument()
    // A cast credit with no character name.
    expect(screen.getByText('Actor')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('button', { name: 'Clear filter: Amy Adams' }),
    )
    await screen.findByRole('link', { name: 'Dune' })
    expect(screen.queryByText(/Louise Banks/)).toBeNull()
  })

  it('drops a person the library does not know', async () => {
    const { history } = renderBrowse(
      '/browse?person=11111111-1111-4111-8111-111111111111&sort=title',
    )

    await screen.findByRole('link', { name: 'Dune' })
    expect(history.location.search).toBe('?sort=title')
    expect(screen.queryByRole('button', { name: /Clear filter/ })).toBeNull()
  })

  it('drops a person ID that is not a UUID without asking for it', async () => {
    const { history, requests } = renderBrowse('/browse?person=nope')

    await screen.findByRole('link', { name: 'Dune' })
    expect(history.location.search).toBe('')
    expect(requests.every((req) => req.personId === '')).toBe(true)
  })

  it('still lists titles when the genre list fails to load', async () => {
    renderBrowse('/browse?genre=g-drama', true)

    expect(
      await screen.findByRole('link', { name: 'The Bear' }),
    ).toBeInTheDocument()
  })

  it('offers to clear the filters when nothing matches', async () => {
    const { history } = renderBrowse(
      '/browse?type=movies&genre=g-drama&sort=title',
    )

    expect(
      await screen.findByText('No titles match these filters'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))

    expect(
      await screen.findByRole('link', { name: 'Dune' }),
    ).toBeInTheDocument()
    expect(history.location.search).toBe('')
  })

  it('sends a top-bar search to the Search page without the Browse filters', async () => {
    const { history } = renderBrowse('/browse?type=movies')

    await screen.findByRole('link', { name: 'Dune' })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.change(
      await screen.findByRole('searchbox', { name: 'Search titles' }),
      { target: { value: 'dun' } },
    )

    await waitFor(() => expect(history.location.pathname).toBe('/search'))
    expect(history.location.search).toBe('?q=dun')
  })

  it('ignores a text query in the URL', async () => {
    const { requests } = renderBrowse('/browse?q=zzz')

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Browse' }),
    ).toBeInTheDocument()
    await screen.findByRole('link', { name: 'Dune' })
    expect(requests[0]?.query).toBe('')
  })
})
