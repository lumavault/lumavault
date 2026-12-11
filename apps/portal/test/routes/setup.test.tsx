import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CompleteSetupResponseSchema,
  GetSetupStatusResponseSchema,
  GetViewerResponseSchema,
  Role,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { describe, expect, it } from 'vitest'

describe('Setup route (/setup)', () => {
  it('shows admin email hint, completes setup, and lands on / when session is active', async () => {
    let setupDone = false
    let sentLimit: bigint | undefined
    const { router } = renderPortal({
      initialPath: '/setup',
      unauthenticated: true,
      iamHandlers: {
        getSetupStatus: () =>
          create(GetSetupStatusResponseSchema, {
            needsSetup: !setupDone,
            adminEmailRequired: true,
            storageLimitCeilingBytes: 1536n * 1024n ** 3n + 7n,
          }),
        completeSetup: (req) => {
          setupDone = true
          sentLimit = req.storageLimitBytes
          return create(CompleteSetupResponseSchema, {
            user: {
              id: 'admin-1',
              name: req.name,
              email: req.email,
              isSuperAdmin: true,
            },
            household: {
              id: 'house-1',
              name: req.householdName,
              ownerUserId: 'admin-1',
            },
          })
        },
        getViewer: () => {
          if (!setupDone) {
            throw new ConnectError('sign in required', Code.Unauthenticated)
          }
          return create(GetViewerResponseSchema, {
            user: {
              id: 'admin-1',
              name: 'Vishrut',
              email: 'admin@example.com',
              isSuperAdmin: true,
            },
            household: {
              id: 'house-1',
              name: 'Agrawal Home',
              ownerUserId: 'admin-1',
            },
            role: Role.OWNER,
          })
        },
      },
    })

    expect(await screen.findByText('Admin email required')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Your name'), {
      target: { value: 'Vishrut' },
    })
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'admin@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'correct-horse-battery' },
    })
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'correct-horse-battery' },
    })
    fireEvent.change(screen.getByLabelText('Household name'), {
      target: { value: 'Agrawal Home' },
    })

    // Prefilled with the ceiling rounded down to whole units.
    expect(screen.getByLabelText('Storage limit')).toHaveValue('1')
    expect(screen.getByText(/allows up to 1\.5 TB today/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Storage limit'), {
      target: { value: '2' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Complete setup' }))
    expect(await screen.findByText('Enter at most 1.5 TB.')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Storage limit'), {
      target: { value: '0' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Complete setup' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/')
    })
    expect(sentLimit).toBe(0n)
  })

  it('sends the admin to /login with a notice if automatic sign-in failed after setup', async () => {
    let setupDone = false
    const { router } = renderPortal({
      initialPath: '/setup',
      unauthenticated: true,
      iamHandlers: {
        getSetupStatus: () =>
          create(GetSetupStatusResponseSchema, {
            needsSetup: !setupDone,
            adminEmailRequired: false,
          }),
        completeSetup: () => {
          setupDone = true
          return create(CompleteSetupResponseSchema, {})
        },
        getViewer: () => {
          throw new ConnectError('sign in required', Code.Unauthenticated)
        },
      },
    })

    expect(await screen.findByText('Set up LumaVault')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Your name'), {
      target: { value: 'Owner' },
    })
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'owner@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'strongpassword123' },
    })
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'strongpassword123' },
    })
    fireEvent.change(screen.getByLabelText('Household name'), {
      target: { value: 'Home' },
    })
    expect(screen.getByText(/free disk space is unknown/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Storage limit'), {
      target: { value: '500' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Complete setup' }))

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/login')
    })
    expect(await screen.findByText('Setup complete')).toBeInTheDocument()
  })

  it('redirects away from /setup once setup is already complete', async () => {
    const { router } = renderPortal({
      initialPath: '/setup',
    })

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/')
    })
  })

  it('groups the form into sections and checks the new password as it is typed', async () => {
    renderPortal({
      initialPath: '/setup',
      unauthenticated: true,
      iamHandlers: {
        getSetupStatus: () =>
          create(GetSetupStatusResponseSchema, { needsSetup: true }),
      },
    })

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Set up LumaVault',
      }),
    ).toBeInTheDocument()

    const account = screen.getByRole('group', { name: 'Your account' })
    expect(within(account).getByLabelText('Your name')).toHaveFocus()
    expect(
      within(screen.getByRole('group', { name: 'Household' })).getByLabelText(
        'Household name',
      ),
    ).toBeInTheDocument()
    expect(
      within(screen.getByRole('group', { name: 'Storage' })).getByLabelText(
        'Storage limit',
      ),
    ).toBeInTheDocument()

    expect(screen.queryByText(/^Strength:/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'Correct-horse-9' },
    })
    expect(screen.getByText('Strength: Strong')).toBeInTheDocument()

    expect(screen.queryByText('Passwords match')).toBeNull()
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'Correct-horse-9' },
    })
    expect(screen.getByText('Passwords match')).toBeInTheDocument()
  })
})
