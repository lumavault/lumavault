import { create } from '@bufbuild/protobuf'
import {
  GetMyListIdsResponseSchema,
  SetWatchedResponseSchema,
  type GetTitleRequest,
  type SetWatchedRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { partWatched, watched } from '#test/support/cinema-progress'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import { seriesTitle } from '#test/support/cinema-title'
import {
  renderCinema,
  type RenderCinemaOptions,
} from '#test/support/render-cinema'
import { describe, expect, it } from 'vitest'

const severance = makeFullSeries(
  { id: 's-severance', tmdbId: 95396, title: 'Severance' },
  [
    makeEpisode(1, 1, { title: 'Good News About Hell', progress: watched() }),
    makeEpisode(1, 2, { title: 'Half Loop', progress: watched() }),
    makeEpisode(2, 1, { title: 'Hello, Ms. Cobel' }),
    makeEpisode(2, 2, {
      title: 'Goodbye, Mrs. Selvig',
      progress: partWatched(),
    }),
  ],
)

function renderSeries(
  series = severance,
  handlers: RenderCinemaOptions['cinemaHandlers'] = {},
) {
  return renderCinema({
    initialPath: `/series/${series.id}`,
    cinemaHandlers: {
      getTitle: () => seriesTitle(series),
      ...handlers,
    },
  })
}

function episodeTitles() {
  return within(screen.getByRole('list', { name: 'Episodes' }))
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent)
}

describe('Series page', () => {
  it('resumes the episode in progress and opens on its season', async () => {
    const requests: GetTitleRequest[] = []
    renderSeries(severance, {
      getTitle: (request) => {
        requests.push(request)
        return seriesTitle(severance)
      },
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Severance' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Resume S2 E2' })).toHaveAttribute(
      'href',
      '/watch/episode/e-2-2',
    )
    expect(episodeTitles()).toEqual([
      '1. Hello, Ms. Cobel',
      '2. Goodbye, Mrs. Selvig',
    ])
    expect(requests[0]!.title).toMatchObject({
      case: 'library',
      value: { target: { case: 'seriesId', value: 's-severance' } },
    })
  })

  it("shows the chosen season's episodes", async () => {
    renderSeries()

    fireEvent.click(await screen.findByRole('combobox', { name: 'Season' }))
    const seasonOne = await screen.findByRole('option', { name: 'Season 1' })
    // Base UI selects an option on the full pointer sequence, not on click alone.
    fireEvent.pointerDown(seasonOne)
    fireEvent.mouseDown(seasonOne)
    fireEvent.pointerUp(seasonOne)
    fireEvent.click(seasonOne)

    await waitFor(() =>
      expect(episodeTitles()).toEqual([
        '1. Good News About Hell',
        '2. Half Loop',
      ]),
    )
    expect(
      screen.getByRole('link', {
        name: 'Play episode 1, Good News About Hell',
      }),
    ).toHaveAttribute('href', '/watch/episode/e-1-1')
  })

  it('plays the first episode of a new series', async () => {
    const pilot = makeFullSeries({ id: 's-new', title: 'New Show' }, [
      makeEpisode(1, 1),
      makeEpisode(1, 2),
    ])
    renderSeries(pilot)

    expect(
      await screen.findByRole('link', { name: 'Play S1 E1' }),
    ).toHaveAttribute('href', '/watch/episode/e-1-1')
    expect(screen.queryByRole('combobox', { name: 'Season' })).toBeNull()
    expect(
      screen.getByRole('heading', { name: 'Season 1' }),
    ).toBeInTheDocument()
  })

  it('marks an episode watched from its menu', async () => {
    const requests: SetWatchedRequest[] = []
    renderSeries(severance, {
      setWatched: (request) => {
        requests.push(request)
        return create(SetWatchedResponseSchema, { progress: watched() })
      },
    })

    fireEvent.click(
      await screen.findByRole('button', { name: 'More for episode 1' }),
    )
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Mark watched' }),
    )

    await waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0]!.watched).toBe(true)
    expect(requests[0]!.target?.target).toEqual({
      case: 'episodeId',
      value: 'e-2-1',
    })
  })

  it('shows a saved series as on My List', async () => {
    renderSeries(severance, {
      getMyListIds: () =>
        create(GetMyListIdsResponseSchema, { seriesTmdbIds: [95396] }),
    })

    const button = await screen.findByRole('button', { name: 'My List' })
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).toHaveAttribute('aria-pressed', 'true')
  })

  it('does not count a saved movie with the same TMDB ID', async () => {
    renderSeries(severance, {
      getMyListIds: () =>
        create(GetMyListIdsResponseSchema, { movieTmdbIds: [95396] }),
    })

    const button = await screen.findByRole('button', { name: 'My List' })
    await waitFor(() => expect(button).toBeEnabled())
    expect(button).toHaveAttribute('aria-pressed', 'false')
  })
})
