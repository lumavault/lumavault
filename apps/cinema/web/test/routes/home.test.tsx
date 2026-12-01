import { Code, ConnectError } from '@connectrpc/connect'
import { act, fireEvent, screen, within } from '@testing-library/react'
import {
  continueEpisode,
  continueMovie,
  makeHome,
  makeMovie,
  makeSeries,
  movieItem,
  seriesItem,
} from '#test/support/cinema-data'
import { renderCinema } from '#test/support/render-cinema'
import { afterEach, describe, expect, it, vi } from 'vitest'

const arrival = makeMovie({ id: 'm-arrival', title: 'Arrival' })
const dune = makeMovie({ id: 'm-dune', title: 'Dune', posterUrl: '' })
const severance = makeSeries({ id: 's-severance', title: 'Severance' })
const andor = makeSeries({ id: 's-andor', title: 'Andor' })

const fullHome = makeHome({
  heroes: [movieItem(arrival), seriesItem(severance), seriesItem(andor)],
  continueWatching: [
    continueEpisode(severance, {
      id: 'e-sev-1-3',
      season: 1,
      episode: 3,
      title: 'In Perpetuity',
    }),
    continueMovie(arrival),
  ],
  recentlyAdded: [movieItem(arrival), seriesItem(severance)],
  movies: [arrival, dune],
  series: [severance, andor],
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

  it('opens the player from Continue Watching with progress shown', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Continue Watching' })
    const episode = row('Continue Watching').getByRole('link', {
      name: 'Resume Severance, S1 E3',
    })
    expect(episode).toHaveAttribute('href', '/watch/episode/e-sev-1-3')
    expect(episode).toHaveTextContent('S1 E3: In Perpetuity')
    expect(
      within(episode).getByRole('progressbar', { name: '50% watched' }),
    ).toBeInTheDocument()
    expect(
      row('Continue Watching').getByRole('link', { name: 'Resume Arrival' }),
    ).toHaveAttribute('href', '/watch/movie/m-arrival')
  })

  it('plays a movie card and opens the page for a series card', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Recently Added' })
    expect(
      row('Recently Added').getByRole('link', { name: 'Play Arrival' }),
    ).toHaveAttribute('href', '/watch/movie/m-arrival')
    expect(
      row('Recently Added').getByRole('link', { name: 'Severance' }),
    ).toHaveAttribute('href', '/series/s-severance')
    expect(row('Series').getByRole('link', { name: 'Andor' })).toHaveAttribute(
      'href',
      '/series/s-andor',
    )
  })

  it('ends Movies and Series with a link to browse', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Movies' })
    expect(
      row('Movies').getByRole('link', { name: 'See all movies' }),
    ).toHaveAttribute('href', '/browse?tab=movies')
    expect(
      row('Series').getByRole('link', { name: 'See all series' }),
    ).toHaveAttribute('href', '/browse?tab=series')
  })

  it('shows the title when a poster is missing', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Movies' })
    const card = row('Movies').getByRole('link', { name: 'Play Dune' })
    const art = within(card).getByRole('img', { name: 'Dune' })
    expect(art.tagName).toBe('DIV')
    expect(art).toHaveTextContent('Dune')
  })

  it('moves between cards with the arrow keys', async () => {
    renderHome()

    await screen.findByRole('region', { name: 'Movies' })
    const first = row('Movies').getByRole('link', { name: 'Play Arrival' })
    first.focus()

    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(row('Movies').getByRole('link', { name: 'Play Dune' })).toHaveFocus()

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(
      row('Movies').getByRole('link', { name: 'See all movies' }),
    ).toHaveFocus()

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(row('Movies').getByRole('link', { name: 'Play Dune' })).toHaveFocus()
  })

  it('leaves out empty rows', async () => {
    renderHome(
      makeHome({
        heroes: [movieItem(arrival)],
        recentlyAdded: [movieItem(arrival)],
        movies: [arrival],
      }),
    )

    await screen.findByRole('region', { name: 'Movies' })
    expect(
      screen.queryByRole('region', { name: 'Continue Watching' }),
    ).toBeNull()
    expect(screen.queryByRole('region', { name: 'Series' })).toBeNull()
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
