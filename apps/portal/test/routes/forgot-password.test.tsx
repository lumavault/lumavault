import { fireEvent, screen, waitFor } from '@testing-library/react'
import { createFakeAuthClient, renderPortal } from '#test/support/render-portal'
import { describe, expect, it, vi } from 'vitest'

describe('Forgot password route (/forgot-password)', () => {
  it('requests a password reset email and shows confirmation', async () => {
    const requestPasswordReset = vi.fn(async () => ({
      data: { status: true },
    }))
    const authClient = createFakeAuthClient({ requestPasswordReset })

    renderPortal({
      initialPath: '/forgot-password',
      unauthenticated: true,
      authClient,
    })

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Reset your password',
      }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toHaveFocus()

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'ada@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))

    expect(await screen.findByText('Check your email')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Back to sign in' }),
    ).toHaveAttribute('href', '/login')
    expect(requestPasswordReset).toHaveBeenCalledWith({
      email: 'ada@example.com',
      redirectTo: 'http://localhost:3000/reset-password',
    })
  })

  it('carries returnTo into the reset link and back to sign in', async () => {
    const requestPasswordReset = vi.fn(async () => ({
      data: { status: true },
    }))
    const authClient = createFakeAuthClient({ requestPasswordReset })

    renderPortal({
      initialPath:
        '/forgot-password?returnTo=%2Fpair%3Fcode%3DAB23CD%26app%3Dcinema',
      unauthenticated: true,
      authClient,
    })

    expect(
      await screen.findByRole('link', { name: 'Back to sign in' }),
    ).toHaveAttribute(
      'href',
      '/login?returnTo=%2Fpair%3Fcode%3DAB23CD%26app%3Dcinema',
    )
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'user@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))

    expect(await screen.findByText('Check your email')).toBeInTheDocument()
    expect(requestPasswordReset).toHaveBeenCalledWith({
      email: 'user@example.com',
      redirectTo:
        'http://localhost:3000/reset-password?returnTo=%2Fpair%3Fcode%3DAB23CD%26app%3Dcinema',
    })
    expect(
      screen.getByRole('link', { name: 'Back to sign in' }),
    ).toHaveAttribute(
      'href',
      '/login?returnTo=%2Fpair%3Fcode%3DAB23CD%26app%3Dcinema',
    )
  })

  it('validates the email before submitting', async () => {
    const requestPasswordReset = vi.fn(async () => ({
      data: { status: true },
    }))
    const authClient = createFakeAuthClient({ requestPasswordReset })

    renderPortal({
      initialPath: '/forgot-password',
      unauthenticated: true,
      authClient,
    })

    expect(await screen.findByText('Reset your password')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))

    expect(
      await screen.findByText('Enter a valid email address.'),
    ).toBeInTheDocument()
    expect(requestPasswordReset).not.toHaveBeenCalled()
  })

  it('displays an error alert when the request fails', async () => {
    const requestPasswordReset = vi.fn(async () => ({
      error: { status: 429, message: 'Too many requests' },
    }))
    const authClient = createFakeAuthClient({ requestPasswordReset })

    renderPortal({
      initialPath: '/forgot-password',
      unauthenticated: true,
      authClient,
    })

    expect(await screen.findByText('Reset your password')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'ada@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))

    await waitFor(() => {
      expect(
        screen.getByText('Too many attempts. Wait a moment and try again.'),
      ).toBeInTheDocument()
    })
  })
})
