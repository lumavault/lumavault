import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CopyLinkAlert } from '#components/ui/custom/copy-link-alert'
import { describe, expect, it, vi } from 'vitest'

describe('CopyLinkAlert', () => {
  it('displays the link and copies it to the clipboard', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    render(
      <CopyLinkAlert
        title="Invite sent"
        description="Share this link:"
        url="http://localhost:3000/invite/member/123"
        inputLabel="Invite link"
      />,
    )

    expect(screen.getByLabelText('Invite link')).toHaveValue(
      'http://localhost:3000/invite/member/123',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'http://localhost:3000/invite/member/123',
      )
    })
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })
})
