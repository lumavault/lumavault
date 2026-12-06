import { render, screen } from '@testing-library/react'
import { StatStrip } from '#components/ui/custom/stat-strip'
import { describe, expect, it } from 'vitest'

describe('StatStrip', () => {
  it('pairs each label with its value and notes the scope', () => {
    render(
      <StatStrip
        items={[
          { label: 'Households', value: 6 },
          { label: 'Over cap', value: 1, tone: 'danger' },
          { label: 'Used', value: '943 GB' },
        ]}
        note="Totals for this page"
      />,
    )
    const terms = screen.getAllByRole('term').map((term) => term.textContent)
    const values = screen
      .getAllByRole('definition')
      .map((value) => value.textContent)
    expect(terms).toEqual(['Households', 'Over cap', 'Used'])
    expect(values).toEqual(['6', '1', '943 GB'])
    expect(screen.getByText('Totals for this page')).toBeInTheDocument()
  })

  it('stretches an odd last tile across the phone grid', () => {
    render(
      <StatStrip
        items={[
          { label: 'A', value: 1 },
          { label: 'B', value: 2 },
          { label: 'C', value: 3 },
        ]}
      />,
    )
    const last = screen.getByText('C').closest('div')
    expect(last).toHaveClass('col-span-2')
    expect(screen.getByText('A').closest('div')).not.toHaveClass('col-span-2')
  })

  it('uses the darker amber for warning values so they stay readable on white', () => {
    render(
      <StatStrip
        items={[{ label: 'Expiring soon', value: 2, tone: 'warning' }]}
      />,
    )
    expect(screen.getByRole('definition')).toHaveClass('text-amber-700')
  })
})
