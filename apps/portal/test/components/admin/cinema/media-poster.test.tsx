import { fireEvent, render, screen } from '@testing-library/react'
import { MediaPoster } from '#/components/admin/cinema/media-poster'
import { describe, expect, it } from 'vitest'

describe('MediaPoster', () => {
  it('shows the artwork when there is a poster link', () => {
    render(
      <MediaPoster
        title="Arrival (2016)"
        alt="Arrival (2016)"
        kind="movie"
        posterUrl="https://img.example/arrival.jpg"
      />,
    )

    expect(screen.getByRole('img', { name: 'Arrival (2016)' })).toHaveAttribute(
      'src',
      'https://img.example/arrival.jpg',
    )
    expect(screen.queryByText('AR')).not.toBeInTheDocument()
  })

  it('falls back to initials when there is no artwork or it fails to load', () => {
    const { rerender } = render(<MediaPoster title="The Bear" kind="series" />)
    expect(screen.getByText('TB')).toBeInTheDocument()

    rerender(
      <MediaPoster
        title="Dune S01E02"
        kind="series"
        posterUrl="https://img.example/broken.jpg"
      />,
    )
    const image = document.querySelector('img')
    expect(image).not.toBeNull()
    fireEvent.error(image!)
    expect(screen.getByText('DU')).toBeInTheDocument()
    expect(document.querySelector('img')).toBeNull()
  })
})
