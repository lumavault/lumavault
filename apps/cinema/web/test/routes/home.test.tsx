import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  ShelfItemSchema,
  ShelfKind,
  ShelfSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CheckRequestableResponseSchema,
  GetRequestStatusesResponseSchema,
  RequestStatus,
  RequestTitleResponseSchema,
  type RequestTitleRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { confirmAudio } from '#test/support/audio-language'
import {
  makeMovie,
  makeSeries,
  movieItem,
  seriesItem,
} from '#test/support/cinema-catalog'
import {
  continueEpisode,
  continueMovie,
  continueWatchingShelf,
  makeHome,
  makeShelf,
  recentlyAddedShelf,
} from '#test/support/cinema-home'
import { partWatched } from '#test/support/cinema-progress'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import { movieTitle, seriesTitle } from '#test/support/cinema-title'
import { renderCinema } from '#test/support/render-cinema'
import { afterEach, describe, expect, it, vi } from 'vitest'

const arrival = makeMovie({ id: 'm-arrival', title: 'Arrival' })
const dune = makeMovie({ id: 'm-dune', title: 'Dune', posterUrl: '' })
const severance = makeSeries({ id: 's-severance', title: 'Severance' })
const andor = makeSeries({ id: 's-andor', title: 'Andor' })

const fullHome = makeHome({
  heroes: [movieItem(arrival), seriesItem(severance), seriesItem(andor)],
  shelves: [
    continueWatchingShelf([
      continueEpisode(severance, {
        id: 'e-sev-1-3',
        season: 1,
        episode: 3,
        title: 'In Perpetuity',
      }),
      continueMovie(arrival),
    ]),
    recentlyAddedShelf([arrival, dune, severance, andor]),
  ],
})

function renderHome(home = fullHome) {
  return renderCinema({ cinemaHandlers: { getHome: () => home } })
}

function row(name: string) {
  return within(screen.getByRole('region', { name }))
}

afterEach(() => {
  vi.useRealTimers()
})

describe('Cinema home', () => {
  it('features a title with Play and More Info', async () => {
    renderHome()

    const hero = await screen.findByRole('region', { name: 'Featured' })
    expect(
      within(hero).getByRole('heading', { name: 'Arrival' }),
    ).toBeInTheDocument()
    expect(within(hero).getByText('1h 56m')).toBeInTheDocument()
    expect(within(hero).getByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/watch/movie/m-arrival',
    )
    expect(
      within(hero).getByRole('link', { name: 'More Info' }),
    ).toHaveAttribute('href', '/movie/m-arrival')
  })

  it('resumes a featured series where the viewer left off', async () => {
    renderHome()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Show Severance' }),
    )

    const hero = screen.getByRole('region', { name: 'Featured' })
    expect(
      within(hero).getByRole('heading', { name: 'Severance' }),
    ).toBeInTheDocument()
    expect(within(hero).getByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/watch/episode/e-sev-1-3',
    )
    expect(
      within(hero).getByRole('link', { name: 'More Info' }),
    ).toHaveAttribute('href', '/series/s-severance')
  })

  it('opens the series page from Play on a series not yet started', async () => {
    renderHome()

    fireEvent.click(await screen.findByRole('button', { name: 'Show Andor' }))

    const hero = screen.getByRole('region', { name: 'Featured' })
    expect(within(hero).getByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/series/s-andor',
    )
  })

  it('rotates to the next featured title on its own', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderHome()

    const hero = await screen.findByRole('region', { name: 'Featured' })
    expect(
      within(hero).getByRole('heading', { name: 'Arrival' }),
    ).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(8000)
    })

    expect(
      within(hero).getByRole('heading', { name: 'Severance' }),
    ).toBeInTheDocument()
  })

  it('opens a Continue Watching popover on click with Play and title page links', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Continue Watching' })
    const continueRow = row('Continue Watching')
    const episode = continueRow.getByRole('button', {
      name: 'Severance, S1 E3',
    })
    expect(episode).toHaveAttribute('aria-expanded', 'false')
    expect(episode).toHaveTextContent('S1 E3: In Perpetuity')
    expect(
      within(episode).getByRole('progressbar', { name: '50% watched' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('dialog', { name: 'Severance, S1 E3' }),
    ).toBeNull()

    fireEvent.click(episode)
    const episodePopover = await screen.findByRole('dialog', {
      name: 'Severance, S1 E3',
    })
    expect(episode).toHaveAttribute('aria-expanded', 'true')
    expect(
      within(episodePopover).getByRole('link', { name: 'Play' }),
    ).toHaveAttribute('href', '/watch/episode/e-sev-1-3')
    expect(
      within(episodePopover).getByRole('link', { name: 'Go to series' }),
    ).toHaveAttribute('href', '/series/s-severance')

    const movie = continueRow.getByRole('button', { name: 'Arrival' })
    fireEvent.click(movie)
    const moviePopover = await screen.findByRole('dialog', { name: 'Arrival' })
    expect(
      within(moviePopover).getByRole('link', { name: 'Play' }),
    ).toHaveAttribute('href', '/watch/movie/m-arrival')
    expect(
      within(moviePopover).getByRole('link', { name: 'Go to movie' }),
    ).toHaveAttribute('href', '/movie/m-arrival')

    fireEvent.keyDown(moviePopover, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Arrival' })).toBeNull(),
    )
    expect(movie).toHaveAttribute('aria-expanded', 'false')
  })

  it('plays a movie card and opens the page for a series card', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Recently Added' })
    expect(
      row('Recently Added').getByRole('link', { name: 'Arrival' }),
    ).toHaveAttribute('href', '/movie/m-arrival')
    expect(
      row('Recently Added').getByRole('link', { name: 'Severance' }),
    ).toHaveAttribute('href', '/series/s-severance')
  })

  it('renders every shelf the server sends, in its order, under its title', async () => {
    renderHome(
      makeHome({
        shelves: [
          makeShelf(ShelfKind.GENRE, 'Science Fiction', [arrival, andor]),
          recentlyAddedShelf([dune]),
        ],
      }),
    )

    await screen.findByRole('region', { name: 'Science Fiction' })
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(['Science Fiction', 'Recently Added'])
    expect(
      row('Science Fiction').getByRole('link', { name: 'Arrival' }),
    ).toHaveAttribute('href', '/movie/m-arrival')
    expect(
      row('Science Fiction').getByRole('link', { name: 'Andor' }),
    ).toHaveAttribute('href', '/series/s-andor')
  })

  it('shows outside titles on a shelf with the outside card, no badge and My List', async () => {
    const outside = (tmdbId: number, kind: CatalogKind, title: string) =>
      create(ShelfItemSchema, {
        item: {
          case: 'outsideTitle',
          value: create(CatalogSearchResultSchema, {
            kind,
            tmdbId,
            title,
            releaseYear: 2021,
          }),
        },
      })
    renderHome(
      makeHome({
        shelves: [
          create(ShelfSchema, {
            kind: ShelfKind.BECAUSE_YOU_WATCHED,
            title: 'Because you watched Arrival',
            items: [
              outside(438631, CatalogKind.MOVIE, 'Dune'),
              outside(94997, CatalogKind.SERIES, 'House of the Dragon'),
            ],
          }),
        ],
      }),
    )

    await screen.findByRole('region', { name: 'Because you watched Arrival' })
    const shelf = row('Because you watched Arrival')
    expect(shelf.getByRole('link', { name: 'Dune' })).toHaveAttribute(
      'href',
      '/title/movie/438631',
    )
    expect(
      shelf.getByRole('link', { name: 'House of the Dragon' }),
    ).toHaveAttribute('href', '/title/series/94997')
    expect(shelf.queryByText('Not in library')).not.toBeInTheDocument()
    expect(shelf.getAllByRole('button', { name: /my list/i })).toHaveLength(2)
    expect(shelf.queryByRole('button', { name: /request/i })).toBeNull()
  })

  it('shows the title when a poster is missing', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Recently Added' })
    const card = row('Recently Added').getByRole('link', { name: 'Dune' })
    const art = within(card).getByRole('img', { name: 'Dune' })
    expect(art.tagName).toBe('DIV')
    expect(art).toHaveTextContent('Dune')
  })

  it('moves between cards with the arrow keys', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Recently Added' })
    const recent = row('Recently Added')
    const first = recent.getByRole('link', { name: 'Arrival' })
    first.focus()

    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(recent.getByRole('link', { name: 'Dune' })).toHaveFocus()

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(recent.getByRole('link', { name: 'Severance' })).toHaveFocus()

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(recent.getByRole('link', { name: 'Dune' })).toHaveFocus()
  })

  it('leaves out empty rows', async () => {
    renderHome(
      makeHome({
        heroes: [movieItem(arrival)],
        shelves: [continueWatchingShelf([]), recentlyAddedShelf([arrival])],
      }),
    )

    await screen.findByRole('region', { name: 'Recently Added' })
    expect(
      screen.queryByRole('region', { name: 'Continue Watching' }),
    ).toBeNull()
    expect(screen.queryByRole('button', { name: /^Show / })).toBeNull()
  })

  it('says when the library is empty', async () => {
    renderHome(makeHome())

    expect(await screen.findByText('Nothing to watch yet')).toBeInTheDocument()
    expect(
      screen.getByText(
        "Movies and shows show up here once they're added to the library.",
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Featured' })).toBeNull()
  })

  it('offers a retry when home fails to load', async () => {
    let calls = 0
    renderCinema({
      cinemaHandlers: {
        getHome: () => {
          calls += 1
          if (calls === 1) {
            throw new ConnectError('down', Code.FailedPrecondition)
          }
          return fullHome
        },
      },
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))

    expect(
      await screen.findByRole('region', { name: 'Featured' }),
    ).toBeInTheDocument()
  })
})

describe('Not available titles in Continue Watching', () => {
  const evictedMovie = makeMovie({
    id: 'm-dune',
    tmdbId: 438631,
    title: 'Dune',
    available: false,
    progress: partWatched(),
  })
  const evictedSeries = makeFullSeries(
    { id: 's-severance', title: 'Severance', tmdbId: 95396 },
    [
      makeEpisode(1, 1, { title: 'Good News About Hell' }),
      makeEpisode(1, 2, {
        id: 'e-sev-1-2',
        title: 'Half Loop',
        available: false,
        progress: partWatched(),
      }),
    ],
  )

  function renderNotAvailable() {
    const requests: RequestTitleRequest[] = []
    renderCinema({
      cinemaHandlers: {
        getHome: () =>
          makeHome({
            shelves: [
              continueWatchingShelf([
                continueMovie(evictedMovie),
                continueEpisode(severance, {
                  id: 'e-sev-1-2',
                  season: 1,
                  episode: 2,
                  title: 'Half Loop',
                  available: false,
                }),
              ]),
              recentlyAddedShelf([severance]),
            ],
          }),
        getTitle: (req) =>
          req.title.case === 'library' &&
          req.title.value.target.case === 'seriesId'
            ? seriesTitle(evictedSeries)
            : movieTitle(evictedMovie),
      },
      sourcesHandlers: {
        checkRequestable: () =>
          create(CheckRequestableResponseSchema, { requestable: true }),
        getRequestStatuses: (req) =>
          create(GetRequestStatusesResponseSchema, {
            titles: req.targets.map((target) => ({
              target,
              status: requests.length
                ? RequestStatus.REQUESTED
                : RequestStatus.NOT_REQUESTED,
            })),
          }),
        requestTitle: (req) => {
          requests.push(req)
          return create(RequestTitleResponseSchema)
        },
      },
    })
    return requests
  }

  it('dims the card, says Not available, and offers no Play', async () => {
    renderNotAvailable()

    await screen.findByRole('region', { name: 'Continue Watching' })
    const card = row('Continue Watching').getByRole('link', {
      name: 'Dune, not available',
    })
    expect(card).toHaveAttribute('href', '/movie/m-dune')
    expect(within(card).getByText('Not available')).toBeInTheDocument()
    expect(
      row('Continue Watching').queryByRole('link', { name: /^Resume / }),
    ).toBeNull()
    expect(screen.queryByRole('link', { name: 'Play' })).toBeNull()
  })

  it('opens the movie page, which requests the movie again', async () => {
    const requests = renderNotAvailable()

    fireEvent.click(
      await screen.findByRole('link', { name: 'Dune, not available' }),
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Dune' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /^(Play|Resume)$/ })).toBeNull()

    const request = await screen.findByRole('button', { name: 'Request again' })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    await confirmAudio()

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.target?.target).toEqual({
      case: 'tmdbMovieId',
      value: 438631,
    })
    expect(
      await screen.findByText('Downloading to library'),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('not-available')).toBeNull()
    expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled()
  })

  it('opens the series page, which requests the episode again', async () => {
    const requests = renderNotAvailable()

    fireEvent.click(
      await screen.findByRole('link', {
        name: 'Severance, S1 E2: Half Loop, not available',
      }),
    )

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Severance' }),
    ).toBeInTheDocument()
    expect(screen.getByText('S1 E2 not available')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Resume/ })).toBeNull()
    expect(
      screen.queryByRole('link', { name: 'Play episode 2, Half Loop' }),
    ).toBeNull()

    const request = await screen.findByRole('button', {
      name: 'Request episode 2 when ready',
    })
    await waitFor(() => expect(request).toBeEnabled())
    fireEvent.click(request)
    await confirmAudio()

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]?.target?.target).toEqual({
      case: 'episode',
      value: expect.objectContaining({
        tmdbSeriesId: 95396,
        seasonNumber: 1,
        episodeNumber: 2,
      }),
    })
    expect(await screen.findByTestId('next-episode-status')).toHaveTextContent(
      'S1 E2 · Preparing',
    )
    expect(screen.queryByTestId('not-available')).toBeNull()
  })

  it('opens the series page from a featured series whose episode is not available', async () => {
    renderCinema({
      cinemaHandlers: {
        getHome: () =>
          makeHome({
            heroes: [seriesItem(severance)],
            shelves: [
              continueWatchingShelf([
                continueEpisode(severance, {
                  id: 'e-sev-1-2',
                  season: 1,
                  episode: 2,
                  title: 'Half Loop',
                  available: false,
                }),
              ]),
            ],
          }),
      },
    })

    const hero = await screen.findByRole('region', { name: 'Featured' })
    expect(within(hero).getByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/series/s-severance',
    )
  })
})
