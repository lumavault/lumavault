import { screen } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { describe, expect, it } from 'vitest'

describe('Not found page', () => {
  it('shows a friendly 404 with a link home', async () => {
    renderPortal({ initialPath: '/this-page-does-not-exist' })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Page not found' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go home' })).toHaveAttribute(
      'href',
      '/',
    )
  })
})
