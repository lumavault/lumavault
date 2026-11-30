import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
import { PlayLink, type PlayTarget } from '#/components/title/play-link'
import { describe, expect, it } from 'vitest'

function renderPlayLink(playable: PlayTarget) {
  const rootRoute = createRootRoute({
    component: () => <PlayLink playable={playable}>Play</PlayLink>,
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return { ...render(<RouterProvider router={router} />), router }
}

describe('PlayLink', () => {
  it('links a movie to the movie player', async () => {
    renderPlayLink({ case: 'movieId', value: 'm1' })

    expect(await screen.findByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/watch/movie/m1',
    )
  })

  it('links an episode to the episode player', async () => {
    renderPlayLink({ case: 'episodeId', value: 'e7' })

    expect(await screen.findByRole('link', { name: 'Play' })).toHaveAttribute(
      'href',
      '/watch/episode/e7',
    )
  })

  it('renders nothing without a target', async () => {
    const { router } = renderPlayLink({ case: undefined, value: undefined })

    await waitFor(() => expect(router.state.status).toBe('idle'))
    expect(screen.queryByRole('link')).toBeNull()
  })
})
