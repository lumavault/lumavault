import { screen } from '@testing-library/react'
import { MovieDetails } from '#/components/movie/movie-details'
import { SeriesDetails } from '#/components/series/series-details'
import { makeMovie } from '#test/support/cinema-catalog'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import { renderComponent } from '#test/support/render-component'
import { describe, expect, it } from 'vitest'

describe('title page button row', () => {
  it('renders a passed-in action on a movie page', async () => {
    renderComponent(
      <MovieDetails
        movie={makeMovie({ id: 'm1', title: 'Arrival' })}
        extraAction={<button type="button">Save movie</button>}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Save movie' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Play' })).toBeInTheDocument()
  })

  it('renders a passed-in action on a series page', async () => {
    renderComponent(
      <SeriesDetails
        series={makeFullSeries({ id: 's1', title: 'Severance' }, [
          makeEpisode(1, 1),
        ])}
        extraAction={<button type="button">Save series</button>}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Save series' }),
    ).toBeInTheDocument()
  })
})
