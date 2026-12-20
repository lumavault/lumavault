import { BackfillState } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { render, screen } from '@testing-library/react'
import { BackfillBadge } from '#/components/admin/cinema/media-files-columns'
import { describe, expect, it } from 'vitest'

describe('BackfillBadge', () => {
  it('shows a queued or failed re-download', () => {
    const { rerender } = render(
      <BackfillBadge state={BackfillState.QUEUED} />,
    )
    expect(screen.getByText('Re-download queued')).toBeInTheDocument()

    rerender(<BackfillBadge state={BackfillState.FAILED} />)
    expect(screen.getByText('Re-download failed')).toBeInTheDocument()
  })

  it('shows nothing for a file the backfill is done with or never queued', () => {
    for (const state of [BackfillState.UNSPECIFIED, BackfillState.DONE]) {
      const { container, unmount } = render(<BackfillBadge state={state} />)
      expect(container).toBeEmptyDOMElement()
      unmount()
    }
  })
})
