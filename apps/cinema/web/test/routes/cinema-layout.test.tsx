import { create } from '@bufbuild/protobuf'
import { SearchTitlesResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { goToUrl } from '#/lib/navigation'
import { makeViewer, renderCinema } from '#test/support/render-cinema'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('#/lib/navigation', () => ({ goToUrl: vi.fn() }))

afterEach(() => {
  vi.mocked(goToUrl).mockReset()
})

describe('Cinema layout', () => {
  it('sends signed-out visitors to the Portal login with a way back', async () => {
    renderCinema({ unauthenticated: true, initialPath: '/browse?type=series' })

    await waitFor(() => expect(goToUrl).toHaveBeenCalledTimes(1))
    const loginUrl = new URL(vi.mocked(goToUrl).mock.calls[0]![0])
    expect(loginUrl.origin).toBe('http://localhost:3000')
    expect(loginUrl.pathname).toBe('/login')
    expect(loginUrl.searchParams.get('returnTo')).toBe(
      'http://localhost:3002/browse?type=series',
    )
  })

  it('sends the viewer to the Portal login after signing out', async () => {
    const { authClient } = renderCinema()

    fireEvent.click(await screen.findByRole('button', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Sign out' }))

    await waitFor(() =>
      expect(goToUrl).toHaveBeenCalledWith('http://localhost:3000/login'),
    )
    expect(authClient.signOut).toHaveBeenCalledTimes(1)
  })

  it('explains when Cinema is not turned on for the household', async () => {
    renderCinema({ viewer: makeViewer({ enabledApps: [App.PHOTOS] }) })

    expect(
      await screen.findByRole('heading', {
        name: "Cinema isn't turned on for Agrawal Home",
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Go to the Portal' }),
    ).toHaveAttribute('href', 'http://localhost:3000')
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull()
  })

  it('explains when the viewer has no household', async () => {
    renderCinema({ viewer: makeViewer({ noHousehold: true }) })

    expect(
      await screen.findByRole('heading', {
        name: "You're not in a household yet",
      }),
    ).toBeInTheDocument()
    expect(goToUrl).not.toHaveBeenCalled()
  })

  it('lets a Super-Admin with no household watch', async () => {
    renderCinema({
      viewer: makeViewer({ noHousehold: true, isSuperAdmin: true }),
    })

    expect(
      await screen.findByRole('navigation', { name: 'Main' }),
    ).toBeInTheDocument()
  })

  it('shows the top bar with links to home, movies, and series', async () => {
    renderCinema()

    const nav = await screen.findByRole('navigation', { name: 'Main' })
    expect(nav).toBeInTheDocument()
    const brandLink = screen.getByRole('link', { name: 'LumaVault Cinema' })
    expect(brandLink).toHaveAttribute('href', '/')
    expect(brandLink.querySelector('svg')).toHaveAttribute(
      'aria-hidden',
      'true',
    )
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute(
      'href',
      '/',
    )
    expect(screen.getByRole('link', { name: 'Browse' })).toHaveAttribute(
      'href',
      '/browse',
    )
    expect(
      screen.queryByRole('link', { name: 'Movies' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Series' }),
    ).not.toBeInTheDocument()
  })

  it('marks only the current section as active, whatever the Browse filters', async () => {
    renderCinema({ initialPath: '/browse?type=series&sort=title' })

    const browse = await screen.findByRole('link', { name: 'Browse' })
    await waitFor(() => expect(browse).toHaveAttribute('data-status', 'active'))
    expect(screen.getByRole('link', { name: 'Home' })).not.toHaveAttribute(
      'data-status',
    )
  })

  it('turns the top bar solid once the page scrolls', async () => {
    renderCinema()

    const header = (await screen.findByRole('banner')) as HTMLElement
    expect(header.dataset.scrolled).toBe('false')

    Object.defineProperty(window, 'scrollY', { value: 200, configurable: true })
    fireEvent.scroll(window)
    await waitFor(() => expect(header.dataset.scrolled).toBe('true'))
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  })

  it('shows a way home for unknown pages', async () => {
    renderCinema({ initialPath: '/nowhere' })

    expect(
      await screen.findByRole('link', { name: 'Back to Home' }),
    ).toHaveAttribute('href', '/')
  })

  it('opens the mobile navigation menu with links to every section', async () => {
    renderCinema()

    fireEvent.click(
      await screen.findByRole('button', { name: 'Navigation menu' }),
    )

    expect(
      await screen.findByRole('menuitem', { name: 'Home' }),
    ).toHaveAttribute('href', '/')
    expect(screen.getByRole('menuitem', { name: 'Browse' })).toHaveAttribute(
      'href',
      '/browse',
    )
    expect(screen.getByRole('menuitem', { name: 'Discover' })).toHaveAttribute(
      'href',
      '/discover',
    )
    expect(screen.getByRole('menuitem', { name: 'Requests' })).toHaveAttribute(
      'href',
      '/requests',
    )
  })

  it('closes the mobile search overlay without losing an active search query', async () => {
    renderCinema({
      initialPath: '/search?q=dune',
      cinemaHandlers: {
        searchTitles: () => create(SearchTitlesResponseSchema),
      },
    })

    expect(
      await screen.findByRole('searchbox', { name: 'Search titles' }),
    ).toHaveValue('dune')

    fireEvent.click(screen.getByRole('button', { name: 'Close search' }))
    expect(
      screen.queryByRole('searchbox', { name: 'Search titles' }),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(
      await screen.findByRole('searchbox', { name: 'Search titles' }),
    ).toHaveValue('dune')
  })
})
