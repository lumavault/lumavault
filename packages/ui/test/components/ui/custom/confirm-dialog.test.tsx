import { fireEvent, render, screen } from '@testing-library/react'
import { ConfirmDialog } from '#components/ui/custom/confirm-dialog'
import { describe, expect, it, vi } from 'vitest'

describe('ConfirmDialog', () => {
  it('renders title, description, and calls onConfirm when confirmed', () => {
    const onConfirm = vi.fn()
    const onOpenChange = vi.fn()

    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Delete item?"
        description="This action cannot be undone."
        confirmLabel="Delete"
        confirmVariant="destructive"
        onConfirm={onConfirm}
      />,
    )

    expect(screen.getByText('Delete item?')).toBeInTheDocument()
    expect(
      screen.getByText('This action cannot be undone.'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('disables actions while pending', () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="Working"
        description="Please wait."
        confirmLabel="Save"
        isPending
        onConfirm={vi.fn()}
      />,
    )

    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })
})
