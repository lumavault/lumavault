import { fireEvent, render, screen } from '@testing-library/react'
import { CursorPagination } from '#components/ui/custom/cursor-pagination'
import { describe, expect, it, vi } from 'vitest'

describe('CursorPagination', () => {
  it('renders nothing when there are no previous or next pages', () => {
    const { container } = render(
      <CursorPagination
        hasPrevious={false}
        nextPageToken=""
        onPrevious={vi.fn()}
        onNext={vi.fn()}
      />,
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('invokes previous and next callbacks with the token', () => {
    const onPrevious = vi.fn()
    const onNext = vi.fn()

    render(
      <CursorPagination
        hasPrevious
        nextPageToken="cursor-2"
        onPrevious={onPrevious}
        onNext={onNext}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))

    expect(onPrevious).toHaveBeenCalledTimes(1)
    expect(onNext).toHaveBeenCalledWith('cursor-2')
  })
})
