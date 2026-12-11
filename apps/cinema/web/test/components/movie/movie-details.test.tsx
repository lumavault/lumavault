import { screen } from '@testing-library/react'
import { MovieDetails } from '#/components/movie/movie-details'
import { makeMovie } from '#test/support/cinema-catalog'
import { renderComponent } from '#test/support/render-component'
import { describe, expect, it } from 'vitest'

describe('MovieDetails', () => {
  it('renders a passed-in action in the button row', async () => {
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
})
