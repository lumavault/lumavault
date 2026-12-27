import { fireEvent, screen, waitFor } from '@testing-library/react'
import { createFakeAuthClient, renderPortal } from '#test/support/render-portal'
import { describe, expect, it, vi } from 'vitest'

describe('Reset password route (/reset-password)', () => {
  it('submits the new password and redirects to /login with notice', async () => {
    const resetPassword = vi.fn(async () => ({ data: { status: true } }))
    const authClient = createFakeAuthClient({ resetPassword })

    const { router } = renderPortal({
      initialPath: '/reset-password?token=valid-token-123',
      unauthenticated: true,
      authClient,
    })

    expect(await screen.findByText('Set a new password')).toBeInTheDocument()

    fireEvent.change(
      screen.getByLabelText('New password', { selector: 'input' }),
      { target: { value: 'new-secret-password' } },
    )
    fireEvent.change(
      screen.getByLabelText('Confirm new password', { selector: 'input' }),
      { target: { value: 'new-secret-password' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }))

    await waitFor(() => {
      expect(resetPassword).toHaveBeenCalledWith({
        newPassword: 'new-secret-password',
        token: 'valid-token-123',
      })
      expect(router.state.location.pathname).toBe('/login')
      expect(router.state.location.search).toEqual({ notice: 'password-reset' })
    })
  })

  it('keeps returnTo when it sends the visitor back to sign in', async () => {
    const resetPassword = vi.fn(async () => ({ data: { status: true } }))
    const authClient = createFakeAuthClient({ resetPassword })

    const { router } = renderPortal({
      initialPath:
        '/reset-password?returnTo=%2Fpair%3Fcode%3DAB23CD%26app%3Dcinema&token=valid-token-123',
      unauthenticated: true,
      authClient,
    })

    fireEvent.change(
      await screen.findByLabelText('New password', { selector: 'input' }),
      { target: { value: 'new-secret-password' } },
    )
    fireEvent.change(
      screen.getByLabelText('Confirm new password', { selector: 'input' }),
      { target: { value: 'new-secret-password' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/login')
      expect(router.state.location.search).toEqual({
        notice: 'password-reset',
        returnTo: '/pair?code=AB23CD&app=cinema',
      })
    })
  })

  it('keeps returnTo on the links of an expired reset link', async () => {
    renderPortal({
      initialPath:
        '/reset-password?returnTo=%2Fpair%3Fcode%3DAB23CD%26app%3Dcinema&error=INVALID_TOKEN',
      unauthenticated: true,
      authClient: createFakeAuthClient(),
    })

    expect(
      await screen.findByRole('link', { name: 'Request a new reset link' }),
    ).toHaveAttribute(
      'href',
      '/forgot-password?returnTo=%2Fpair%3Fcode%3DAB23CD%26app%3Dcinema',
    )
    expect(
      screen.getByRole('link', { name: 'Back to sign in' }),
    ).toHaveAttribute(
      'href',
      '/login?returnTo=%2Fpair%3Fcode%3DAB23CD%26app%3Dcinema',
    )
  })

  it('shows an error when the token is missing or invalid in URL', async () => {
    const authClient = createFakeAuthClient()

    renderPortal({
      initialPath: '/reset-password?error=INVALID_TOKEN',
      unauthenticated: true,
      authClient,
    })

    expect(
      await screen.findByText(
        'That password reset link is invalid or has expired. Request a new one.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Request a new reset link' }),
    ).toHaveAttribute('href', '/forgot-password')
  })

  it('validates that the new passwords match', async () => {
    const resetPassword = vi.fn(async () => ({ data: { status: true } }))
    const authClient = createFakeAuthClient({ resetPassword })

    renderPortal({
      initialPath: '/reset-password?token=valid-token-123',
      unauthenticated: true,
      authClient,
    })

    expect(await screen.findByText('Set a new password')).toBeInTheDocument()

    fireEvent.change(
      screen.getByLabelText('New password', { selector: 'input' }),
      { target: { value: 'new-secret-password' } },
    )
    fireEvent.change(
      screen.getByLabelText('Confirm new password', { selector: 'input' }),
      { target: { value: 'different-password' } },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }))

    expect(
      await screen.findByText('New passwords do not match.'),
    ).toBeInTheDocument()
    expect(resetPassword).not.toHaveBeenCalled()
  })

  it('shows password strength and a live match hint', async () => {
    renderPortal({
      initialPath: '/reset-password?token=valid-token-123',
      unauthenticated: true,
    })

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Set a new password',
      }),
    ).toBeInTheDocument()

    const newPassword = screen.getByLabelText('New password', {
      selector: 'input',
    })
    expect(newPassword).toHaveFocus()
    fireEvent.change(newPassword, { target: { value: 'short' } })
    expect(screen.getByText('Strength: Too weak')).toBeInTheDocument()

    fireEvent.change(newPassword, { target: { value: 'new-secret-password' } })
    const confirm = screen.getByLabelText('Confirm new password', {
      selector: 'input',
    })
    fireEvent.change(confirm, { target: { value: 'new-secret' } })
    expect(screen.queryByText('Passwords match')).toBeNull()
    fireEvent.change(confirm, { target: { value: 'new-secret-password' } })
    expect(screen.getByText('Passwords match')).toBeInTheDocument()
  })
})
