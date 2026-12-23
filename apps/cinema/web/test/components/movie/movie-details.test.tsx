import { TitleState } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { screen } from '@testing-library/react'
import { MovieDetails } from '#/components/movie/movie-details'
import { makeMovie } from '#test/support/cinema-catalog'
import { makeDetails, NO_DETAILS } from '#test/support/cinema-details'
import { getParagraph } from '#test/support/paragraph'
import { renderComponent } from '#test/support/render-component'
import { describe, expect, it } from 'vitest'

describe('MovieDetails', () => {
  it('renders a passed-in action in the button row', async () => {
    renderComponent(
      <MovieDetails
        movie={makeMovie({ id: 'm1', title: 'Arrival' })}
        state={TitleState.PLAYABLE}
        details={NO_DETAILS}
        extraAction={<button type="button">Save movie</button>}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Save movie' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Play' })).toBeInTheDocument()
  })

  it('shows age rating, score, genres, cast and director', async () => {
    renderComponent(
      <MovieDetails
        movie={makeMovie({
          id: 'm1',
          title: 'Arrival',
          ageRating: 'PG-13',
          score: 7.84,
        })}
        state={TitleState.PLAYABLE}
        details={makeDetails()}
      />,
    )

    expect(await screen.findByText('PG-13')).toBeInTheDocument()
    expect(screen.getByText('TMDB score 7.8 out of 10')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Drama' })).toHaveAttribute(
      'href',
      '/browse?genre=g1',
    )
    expect(
      screen.getByRole('link', { name: 'Science Fiction' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Amy Adams')).toBeInTheDocument()
    expect(getParagraph('Directed by Denis Villeneuve')).toBeInTheDocument()
  })

  it('looks like the plain page when a title has no details', async () => {
    renderComponent(
      <MovieDetails
        movie={makeMovie({ id: 'm1', title: 'Arrival' })}
        state={TitleState.PLAYABLE}
        details={NO_DETAILS}
      />,
    )

    expect(await screen.findByRole('link', { name: 'Play' })).toBeVisible()
    expect(screen.queryByText(/TMDB score/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Cast' })).toBeNull()
    expect(screen.queryByText(/Directed by/)).toBeNull()
  })

  it('shows a Trailer button only when a trailer is stored', async () => {
    renderComponent(
      <MovieDetails
        movie={makeMovie({ id: 'm1', title: 'Arrival' })}
        state={TitleState.PLAYABLE}
        details={makeDetails()}
      />,
    )
    expect(
      await screen.findByRole('button', { name: 'Trailer' }),
    ).toBeInTheDocument()
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('has no Trailer button without a trailer', async () => {
    renderComponent(
      <MovieDetails
        movie={makeMovie({ id: 'm1', title: 'Arrival' })}
        state={TitleState.PLAYABLE}
        details={NO_DETAILS}
      />,
    )
    await screen.findByRole('link', { name: 'Play' })
    expect(screen.queryByRole('button', { name: 'Trailer' })).toBeNull()
  })

  it('labels a playable movie queued when the viewer saved it', async () => {
    const { unmount } = renderComponent(
      <MovieDetails
        movie={makeMovie({ id: 'm1', title: 'Arrival', autoQueued: true })}
        state={TitleState.PLAYABLE}
        details={NO_DETAILS}
      />,
    )
    expect(
      await screen.findByText('Automatically queued for you'),
    ).toBeInTheDocument()
    unmount()

    renderComponent(
      <MovieDetails
        movie={makeMovie({ id: 'm1', title: 'Arrival' })}
        state={TitleState.PLAYABLE}
        details={NO_DETAILS}
      />,
    )
    expect(await screen.findByRole('link', { name: 'Play' })).toBeVisible()
    expect(
      screen.queryByText('Automatically queued for you'),
    ).not.toBeInTheDocument()
  })
})
