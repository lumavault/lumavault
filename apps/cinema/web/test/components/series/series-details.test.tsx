import { CrewRole } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { screen } from '@testing-library/react'
import { SeriesDetails } from '#/components/series/series-details'
import { makeCrew, makeDetails, NO_DETAILS } from '#test/support/cinema-details'
import { makeEpisode, makeFullSeries } from '#test/support/cinema-series'
import { renderComponent } from '#test/support/render-component'
import { describe, expect, it } from 'vitest'

describe('SeriesDetails', () => {
  it('renders a passed-in action in the button row', async () => {
    renderComponent(
      <SeriesDetails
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
    expect(screen.getByText('Created by Dan Erickson')).toBeInTheDocument()
  })
})
