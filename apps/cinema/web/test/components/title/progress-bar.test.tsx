import { create } from '@bufbuild/protobuf'
import { WatchProgressSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { render, screen } from '@testing-library/react'
import { ProgressBar } from '#/components/title/progress-bar'
import { describe, expect, it } from 'vitest'

describe('ProgressBar', () => {
  it('shows how much is watched', () => {
    render(
      <ProgressBar
        progress={create(WatchProgressSchema, {
          positionMs: 45_000n,
          durationMs: 100_000n,
        })}
      />,
    )

    const bar = screen.getByRole('progressbar', { name: '45% watched' })
    expect(bar).toHaveAttribute('aria-valuenow', '45')
  })

  it('renders nothing before anything is watched', () => {
    const { container } = render(<ProgressBar progress={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })
})
