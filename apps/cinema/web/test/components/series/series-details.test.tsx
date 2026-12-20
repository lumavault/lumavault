import { create } from '@bufbuild/protobuf'
import {
  CatalogKind,
  CatalogSearchResultSchema,
  CrewRole,
  TitleState,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { screen } from '@testing-library/react'
import { SeriesDetails } from '#/components/series/series-details'
import { makeCrew, makeDetails, NO_DETAILS } from '#test/support/cinema-details'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import { getParagraph } from '#test/support/paragraph'
import { renderComponent } from '#test/support/render-component'
import { describe, expect, it } from 'vitest'

describe('SeriesDetails', () => {
  it('renders a passed-in action in the button row', async () => {
    renderComponent(
      <SeriesDetails
        state={TitleState.PLAYABLE}
        series={makeFullSeries({ id: 's1', title: 'Severance' }, [
          makeEpisode(1, 1),
        ])}
        details={NO_DETAILS}
        extraAction={<button type="button">Save series</button>}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Save series' }),
    ).toBeInTheDocument()
  })

  it('puts cast and creators after the episodes', async () => {
    const rated = makeFullSeries({ id: 's1', title: 'Severance' }, [
      makeEpisode(1, 1),
    ])
    rated.score = 8.7
    rated.ageRating = 'TV-MA'
    renderComponent(
      <SeriesDetails
        state={TitleState.PLAYABLE}
        series={rated}
        details={makeDetails({
          crew: [makeCrew('c1', 'Dan Erickson', CrewRole.CREATOR)],
        })}
      />,
    )

    const seasons = await screen.findByRole('region', { name: 'Seasons' })
    const cast = screen.getByRole('region', { name: 'Cast' })
    expect(
      seasons.compareDocumentPosition(cast) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(screen.getByText('TV-MA')).toBeInTheDocument()
    expect(screen.getByText('TMDB score 8.7 out of 10')).toBeInTheDocument()
    expect(getParagraph('Created by Dan Erickson')).toBeInTheDocument()
  })

  it('shows a Trailer button only when a trailer is stored', async () => {
    const series = makeFullSeries({ id: 's1', title: 'Severance' }, [
      makeEpisode(1, 1),
    ])
    const { unmount } = renderComponent(
      <SeriesDetails
        state={TitleState.PLAYABLE}
        series={series}
        details={makeDetails()}
      />,
    )
    expect(
      await screen.findByRole('button', { name: 'Trailer' }),
    ).toBeInTheDocument()
    unmount()

    renderComponent(
      <SeriesDetails
        state={TitleState.PLAYABLE}
        series={series}
        details={NO_DETAILS}
      />,
    )
    await screen.findByRole('heading', { name: 'Season 1' })
    expect(screen.queryByRole('button', { name: 'Trailer' })).toBeNull()
  })
})

describe('SeriesDetails similar titles', () => {
  it('puts More like this after the cast and crew', async () => {
    renderComponent(
      <SeriesDetails
        state={TitleState.PLAYABLE}
        series={makeFullSeries({ id: 's1', title: 'Severance' }, [
          makeEpisode(1, 1),
        ])}
        details={makeDetails({
          similarTitles: [
            create(CatalogSearchResultSchema, {
              tmdbId: 5,
              kind: CatalogKind.SERIES,
              title: 'Dark',
            }),
          ],
        })}
      />,
    )

    const cast = await screen.findByRole('region', { name: 'Cast' })
    const similar = screen.getByRole('region', { name: 'More like this' })
    expect(
      cast.compareDocumentPosition(similar) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})
