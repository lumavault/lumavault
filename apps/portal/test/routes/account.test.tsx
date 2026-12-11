import { fireEvent, screen, waitFor } from '@testing-library/react'
import { createFakeAuthClient, renderPortal } from '#test/support/render-portal'
import { describe, expect, it, vi } from 'vitest'

describe('Account route (/account)', () => {
  it('lists, adds, and deletes passkeys and changes password for credential accounts', async () => {
    const passkeys = [
      { id: 'pk-1', name: 'MacBook Air', createdAt: '2026-11-01' },
    ]
    const addPasskey = vi.fn(async (input?: { name?: string }) => {
      const next = {
        id: 'pk-2',
        name: input?.name ?? 'New Key',
        createdAt: '2026-11-26',
      }
      passkeys.push(next)
      return { data: next }
    })
    const deletePasskey = vi.fn(async ({ id }: { id: string }) => {
      const idx = passkeys.findIndex((p) => p.id === id)
      if (idx >= 0) passkeys.splice(idx, 1)
      return { data: {} }
    })
    const changePassword = vi.fn(async () => ({ data: {} }))

    const authClient = createFakeAuthClient({
      changePassword,
      passkey: {
        listUserPasskeys: vi.fn(async () => ({ data: [...passkeys] })),
        addPasskey,
        deletePasskey,
      },
    })

    renderPortal({ initialPath: '/account', authClient })

    expect(await screen.findByText('MacBook Air')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Passkey name'), {
      target: { value: 'iPhone' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }))

    await waitFor(() => {
      expect(addPasskey).toHaveBeenCalledWith({ name: 'iPhone' })
    })
    expect(await screen.findByText('iPhone')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Delete MacBook Air' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    await waitFor(() => {
      expect(deletePasskey).toHaveBeenCalledWith({ id: 'pk-1' })
    })

    fireEvent.change(screen.getByLabelText('Current password'), {
      target: { value: 'old-password' },
    })
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'new-secure-password' },
    })
    expect(screen.queryByText('Passwords match')).toBeNull()
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'new-secure-password' },
    })
    expect(screen.getByText('Passwords match')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }))

    await waitFor(() => {
      expect(changePassword).toHaveBeenCalledWith({
        currentPassword: 'old-password',
        newPassword: 'new-secure-password',
        revokeOtherSessions: true,
      })
    })
    await waitFor(() => {
      expect(screen.getByLabelText('Current password')).toHaveValue('')
    })
  })

  it('lets passwordless accounts create a password and switches to the change-password form', async () => {
    const accounts: { id: string; providerId: string }[] = []
    const setPassword = vi.fn(() => {
      accounts.push({ id: 'acc-1', providerId: 'credential' })
      return {}
    })
    const authClient = createFakeAuthClient({
      listAccounts: vi.fn(async () => ({ data: [...accounts] })),
    })

    renderPortal({
      initialPath: '/account',
      authClient,
      iamHandlers: { setPassword },
    })

    expect(
      await screen.findByText(/Set a password so you can also sign in/i),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument()

    fireEvent.change(
      screen.getByLabelText('New password', { selector: 'input' }),
      { target: { value: 'initial-secure-password' } },
    )
    fireEvent.change(
      screen.getByLabelText('Confirm new password', { selector: 'input' }),
      { target: { value: 'initial-secure-password' } },
    )
    expect(screen.getByText('Passwords match')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create password' }))

    await waitFor(() => {
      expect(setPassword).toHaveBeenCalledWith(
        expect.objectContaining({ newPassword: 'initial-secure-password' }),
        expect.anything(),
      )
    })

    expect(await screen.findByLabelText('Current password')).toBeInTheDocument()
  })

  it('jumps to the passkey name with C and rates a new password as it is typed', async () => {
    renderPortal({ initialPath: '/account' })

    const passkeyName = await screen.findByLabelText('Passkey name')
    expect(passkeyName).not.toHaveFocus()
    fireEvent.keyDown(window, { key: 'c' })
    expect(passkeyName).toHaveFocus()

    fireEvent.change(await screen.findByLabelText('New password'), {
      target: { value: 'Correct-Horse-9' },
    })
    expect(screen.getByText('Strength: Strong')).toBeInTheDocument()
  })

  it('requires a passkey name before starting registration', async () => {
    const addPasskey = vi.fn()
    const authClient = createFakeAuthClient({
      passkey: {
        listUserPasskeys: vi.fn(async () => ({ data: [] })),
        addPasskey,
        deletePasskey: vi.fn(),
      },
    })

    renderPortal({ initialPath: '/account', authClient })

    fireEvent.click(await screen.findByRole('button', { name: 'Add passkey' }))
    expect(
      await screen.findByText('Enter a name for this passkey.'),
    ).toBeInTheDocument()
    expect(addPasskey).not.toHaveBeenCalled()
  })

  it('maps a thrown network error when adding a passkey', async () => {
    const authClient = createFakeAuthClient({
      passkey: {
        listUserPasskeys: vi.fn(async () => ({ data: [] })),
        addPasskey: vi.fn(async () => {
          throw new TypeError('Failed to fetch')
        }),
        deletePasskey: vi.fn(),
      },
    })

    renderPortal({ initialPath: '/account', authClient })

    fireEvent.change(await screen.findByLabelText('Passkey name'), {
      target: { value: 'MacBook Pro' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }))
    expect(
      await screen.findByText(
        'Could not reach the server. Check your connection and try again.',
      ),
    ).toBeInTheDocument()
  })

  it('shows a short error when the passkey prompt is cancelled', async () => {
    const authClient = createFakeAuthClient({
      passkey: {
        listUserPasskeys: vi.fn(async () => ({ data: [] })),
        addPasskey: vi.fn(async () => ({
          data: null,
          error: {
            code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY',
            message:
              'The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.',
            status: 400,
          },
        })),
        deletePasskey: vi.fn(),
      },
    })

    renderPortal({ initialPath: '/account', authClient })

    fireEvent.change(await screen.findByLabelText('Passkey name'), {
      target: { value: 'MacBook Pro' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add passkey' }))
    expect(
      await screen.findByText('Passkey prompt was cancelled.'),
    ).toBeInTheDocument()
  })

  it('shows an error alert instead of "no password set" when listAccounts fails', async () => {
    const authClient = createFakeAuthClient({
      listAccounts: vi.fn(async () => ({
        error: { status: 401, message: 'Unauthorized' },
      })),
    })

    renderPortal({ initialPath: '/account', authClient })

    expect(
      await screen.findByText('Your session expired. Sign in again.'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/does not have a password set/i),
    ).not.toBeInTheDocument()
  })
})
