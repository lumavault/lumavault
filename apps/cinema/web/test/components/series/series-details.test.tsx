import { screen } from '@testing-library/react'
import { SeriesDetails } from '#/components/series/series-details'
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
        extraAction={<button type="button">Save series</button>}
      />,
    )

    expect(
      await screen.findByRole('button', { name: 'Save series' }),
    ).toBeInTheDocument()
  })
})
