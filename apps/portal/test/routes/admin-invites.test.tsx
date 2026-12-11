import { create } from '@bufbuild/protobuf'
import {
  App,
  CreateHouseholdInviteResponseSchema,
  ListHouseholdInvitesResponseSchema,
  RevokeHouseholdInviteResponseSchema,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import type { CreateHouseholdInviteRequest } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { MAX_STORAGE_CAP_BYTES } from '@lumavault/ui/lib/format-bytes'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

describe('Super-Admin invites route (/admin/invites)', () => {
  it('creates a household invite showing the one-time link and revokes existing invites', async () => {
    const openInvites = [
      {
        id: 'inv-old',
        email: 'parents@example.com',
        allowance: {
          storageCapBytes: 200n * 1024n ** 3n,
          enabledApps: [App.PHOTOS, App.CINEMA],
          memberLimit: 4,
        },
        note: 'Parents',
      },
    ]

    renderPortal({
      initialPath: '/admin/invites',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholdInvites: () =>
          create(ListHouseholdInvitesResponseSchema, {
            invites: [...openInvites],
          }),
        createHouseholdInvite: (req) => {
          const created = {
            id: 'inv-new',
            email: req.email,
            allowance: {
              storageCapBytes: req.allowance?.storageCapBytes ?? 0n,
              enabledApps: [...(req.allowance?.enabledApps ?? [])],
              memberLimit: req.allowance?.memberLimit ?? 4,
            },
            note: req.note,
          }
          openInvites.push(created)
          return create(CreateHouseholdInviteResponseSchema, {
            invite: created,
            inviteUrl: 'http://localhost:3000/invite/household/one-time-secret',
          })
        },
        revokeHouseholdInvite: (req) => {
          const idx = openInvites.findIndex((i) => i.id === req.inviteId)
          if (idx >= 0) openInvites.splice(idx, 1)
          return create(RevokeHouseholdInviteResponseSchema, {})
        },
      },
    })

    expect(await screen.findByText('parents@example.com')).toBeInTheDocument()

    // Create new invite.
    fireEvent.click(
      screen.getByRole('button', { name: 'New household invite' }),
    )
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create invite' }),
    )
    expect(await screen.findByLabelText('Email')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'friend@example.com' },
    })
    fireEvent.change(screen.getByLabelText('Note (optional)'), {
      target: { value: 'Best friend' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }))

    expect(
      await screen.findByDisplayValue(
        'http://localhost:3000/invite/household/one-time-secret',
      ),
    ).toBeInTheDocument()
    expect(await screen.findByText('friend@example.com')).toBeInTheDocument()

    // Revoke first invite.
    const revokeBtns = screen.getAllByRole('button', { name: 'Revoke' })
    fireEvent.click(revokeBtns[0]!)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Revoke invite' }),
    )

    await waitFor(() => {
      expect(screen.queryByText('parents@example.com')).not.toBeInTheDocument()
    })
  })

  it('opens the invite form with C and sends preset caps and stepped seats', async () => {
    const requests: CreateHouseholdInviteRequest[] = []
    renderPortal({
      initialPath: '/admin/invites',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholdInvites: () =>
          create(ListHouseholdInvitesResponseSchema, {
            invites: [
              {
                id: 'inv-old',
                email: 'parents@example.com',
                allowance: {
                  storageCapBytes: 200n * 1024n ** 3n,
                  enabledApps: [App.PHOTOS],
                  memberLimit: 4,
                },
              },
            ],
          }),
        createHouseholdInvite: (req) => {
          requests.push(req)
          return create(CreateHouseholdInviteResponseSchema, {
            invite: { id: 'inv-new', email: req.email },
            inviteUrl: 'http://localhost:3000/invite/household/secret-two',
          })
        },
      },
    })

    expect(
      await screen.findByRole('button', { name: 'Maximize Household invites' }),
    ).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'c' })
    await screen.findByRole('button', { name: 'Create invite' })

    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'cousin@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
    expect(screen.getByLabelText('Custom storage cap')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unlimited' }))
    expect(screen.getByRole('button', { name: 'Unlimited' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(
      screen.queryByLabelText('Custom storage cap'),
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Arcade' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Increase member limit' }),
    )
    expect(screen.getByLabelText('Member limit')).toHaveValue(5)
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }))

    expect(
      await screen.findByDisplayValue(
        'http://localhost:3000/invite/household/secret-two',
      ),
    ).toBeInTheDocument()
    expect(requests).toHaveLength(1)
    expect(requests[0]!.allowance?.storageCapBytes).toBe(MAX_STORAGE_CAP_BYTES)
    expect(requests[0]!.allowance?.memberLimit).toBe(5)
    expect(requests[0]!.allowance?.enabledApps).toEqual([
      App.PHOTOS,
      App.CINEMA,
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss invite link' }))
    await waitFor(() => {
      expect(
        screen.queryByDisplayValue(
          'http://localhost:3000/invite/household/secret-two',
        ),
      ).not.toBeInTheDocument()
    })
  })
})
