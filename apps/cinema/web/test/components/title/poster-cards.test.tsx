import { screen } from '@testing-library/react'
import { MovieCard, SeriesCard } from '#/components/title/poster-cards'
import { makeMovie, makeSeries } from '#test/support/cinema-catalog'
import { renderComponent } from '#test/support/render-component'
import { describe, expect, it } from 'vitest'

const movie = makeMovie({ id: 'm1', title: 'Arrival' })
const series = makeSeries({ id: 's1', title: 'Severance' })

describe('poster cards', () => {
  it('links a movie card to the player and a series card to its page', async () => {
    renderComponent(
      <>
        <MovieCard movie={movie} />
        <SeriesCard series={series} />
      </>,
    )

    expect(
      await screen.findByRole('link', { name: 'Play Arrival' }),
    ).toHaveAttribute('href', '/watch/movie/m1')
    expect(screen.getByRole('link', { name: 'Severance' })).toHaveAttribute(
      'href',
      '/series/s1',
    )
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('renders a passed-in action beside the card link', async () => {
    renderComponent(
      <>
        <MovieCard
          movie={movie}
          action={<button type="button">Save movie</button>}
        />
        <SeriesCard
          series={series}
          action={<button type="button">Save series</button>}
        />
      </>,
    )

    expect(
      await screen.findByRole('button', { name: 'Save movie' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Save series' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Play Arrival' }),
    ).not.toContainElement(screen.getByRole('button', { name: 'Save movie' }))
  })
})
