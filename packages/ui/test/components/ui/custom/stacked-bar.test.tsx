import { render, screen } from '@testing-library/react'
import { StackedBar } from '#components/ui/custom/stacked-bar'
import { describe, expect, it } from 'vitest'

function segmentWidths(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      '[data-slot="stacked-bar-segment"]',
    ),
  ).map((el) => el.style.width)
}

describe('StackedBar', () => {
  it('sizes each segment against max and lists every value', () => {
    const { container } = render(
      <StackedBar
        aria-label="Usage"
        max={100n}
        formatValue={(value) => `${value} units`}
        segments={[
          { label: 'Stored', value: 50n },
          { label: 'Uploading', value: 10n },
          { label: 'Downloading', value: 5n },
        ]}
      />,
    )

    expect(screen.getByRole('img', { name: 'Usage' })).toBeInTheDocument()
    expect(segmentWidths(container)).toEqual(['50%', '10%', '5%'])
    expect(screen.getByText('Stored')).toBeInTheDocument()
    expect(screen.getByText('50 units')).toBeInTheDocument()
    expect(screen.getByText('5 units')).toBeInTheDocument()
  })

  it('clips segments past max so the bar ends at 100%', () => {
    const { container } = render(
      <StackedBar
        aria-label="Usage"
        max={100n}
        formatValue={String}
        segments={[
          { label: 'A', value: 80n },
          { label: 'B', value: 40n },
          { label: 'C', value: 10n },
        ]}
      />,
    )

    expect(segmentWidths(container)).toEqual(['80%', '20%', '0%'])
  })

  it('fills the bar when max is zero and anything is used', () => {
    const { container } = render(
      <StackedBar
        aria-label="Usage"
        max={0n}
        formatValue={String}
        segments={[
          { label: 'A', value: 3n },
          { label: 'B', value: 1n },
        ]}
      />,
    )

    expect(segmentWidths(container)).toEqual(['75%', '25%'])
  })
})
