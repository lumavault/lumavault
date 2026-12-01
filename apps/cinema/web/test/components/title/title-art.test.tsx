import { fireEvent, render, screen } from '@testing-library/react'
import { TitleArt } from '#/components/title/title-art'
import { describe, expect, it } from 'vitest'

describe('TitleArt', () => {
  it('shows stored art when there is some', () => {
    render(
      <TitleArt title="Arrival" src="https://art/poster" aspect="poster" />,
    )

    const image = screen.getByRole('img', { name: 'Arrival' })
    expect(image.tagName).toBe('IMG')
    expect(image).toHaveAttribute('src', 'https://art/poster')
  })

  it('shows the title when art is missing', () => {
    render(<TitleArt title="Arrival" src="" aspect="backdrop" />)

    const fallback = screen.getByRole('img', { name: 'Arrival' })
    expect(fallback.tagName).toBe('DIV')
    expect(fallback).toHaveTextContent('Arrival')
  })

  it('falls back to the title when art fails to load', () => {
    render(
      <TitleArt title="Arrival" src="https://art/broken" aspect="backdrop" />,
    )

    fireEvent.error(screen.getByRole('img', { name: 'Arrival' }))

    expect(screen.getByRole('img', { name: 'Arrival' }).tagName).toBe('DIV')
  })

  it('hides decorative art and its fallback from screen readers', () => {
    const { container } = render(
      <TitleArt title="Arrival" src="" aspect="fill" decorative />,
    )

    expect(screen.queryByRole('img')).toBeNull()
    expect(container).not.toHaveTextContent('Arrival')
  })
})
