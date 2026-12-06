import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

beforeEach(() => {
  // jsdom has no layout, and the palette scrolls its active item into view.
  Element.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

function pressSequence(...keys: string[]) {
  for (const key of keys) fireEvent.keyDown(window, { key })
}

describe('PortalCommands', () => {
  it('keeps Server Admin go-to keys and palette entries away from members', async () => {
    const { router } = renderPortal({ initialPath: '/' })

    fireEvent.click(
      await screen.findByRole('button', { name: 'Open command palette' }),
    )
    expect(await screen.findByText('Go to Household')).toBeInTheDocument()
    expect(screen.queryByText('Go to Households')).not.toBeInTheDocument()
    fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' })

    pressSequence('g', 'o')
    expect(router.state.location.pathname).toBe('/')

    // Member go-to keys still work, so the check above is not passing because keys are blocked.
    pressSequence('g', 'm')
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/household'),
    )
  })

  it('navigates to Server Admin pages with go-to keys for a Super-Admin', async () => {
    const { router } = renderPortal({
      initialPath: '/',
      iamHandlers: { getViewer: () => superAdminViewer() },
    })

    await screen.findByRole('button', { name: 'Open command palette' })
    pressSequence('g', 'o')

    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/admin/households'),
    )
  })
})
