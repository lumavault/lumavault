import { create } from '@bufbuild/protobuf'
import {
  App,
  GetViewerResponseSchema,
  ListHouseholdsResponseSchema,
  Role,
  UpdateHouseholdAllowanceResponseSchema,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { MAX_STORAGE_CAP_BYTES } from '@lumavault/ui/lib/format-bytes'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { describe, expect, it, vi } from 'vitest'

function superAdminViewer(memberLimit = 4) {
  return create(GetViewerResponseSchema, {
    user: {
      id: 'admin-1',
      name: 'Server Owner',
      email: 'admin@example.com',
      isSuperAdmin: true,
    },
    household: {
      id: 'house-admin',
      name: 'Owner Home',
      ownerUserId: 'admin-1',
      allowance: {
        storageCapBytes: MAX_STORAGE_CAP_BYTES,
        enabledApps: [App.PHOTOS, App.CINEMA, App.ARCADE],
        memberLimit,
      },
    },
    role: Role.OWNER,
    usage: {
      usedBytes: 10n * 1024n ** 3n,
      reservedBytes: 0n,
      remainingBytes: MAX_STORAGE_CAP_BYTES - 10n * 1024n ** 3n,
    },
  })
}

describe('Super-Admin households route (/admin/households)', () => {
  it('blocks non-Super-Admins from opening /admin/households', async () => {
    const listHouseholds = vi.fn()
    renderPortal({
      initialPath: '/admin/households',
      iamHandlers: {
        listHouseholds,
      },
    })

    expect(
      await screen.findByText('Super-Admin access required'),
    ).toBeInTheDocument()
    expect(listHouseholds).not.toHaveBeenCalled()
  })

  it('preserves the unlimited setup cap, sends only changed mask fields, and refreshes viewer for own household', async () => {
    let viewerCalls = 0
    let currentLimit = 4
    let receivedPaths: string[] = []
    let receivedCap = 0n

    renderPortal({
      initialPath: '/admin/households',
      iamHandlers: {
        getViewer: () => {
          viewerCalls += 1
          return superAdminViewer(currentLimit)
        },
        listHouseholds: () =>
          create(ListHouseholdsResponseSchema, {
            households: [
              {
                household: {
                  id: 'house-admin',
                  name: 'Owner Home',
                  ownerUserId: 'admin-1',
                  allowance: {
                    storageCapBytes: MAX_STORAGE_CAP_BYTES,
                    enabledApps: [App.PHOTOS, App.CINEMA, App.ARCADE],
                    memberLimit: currentLimit,
                  },
                },
                owner: {
                  id: 'admin-1',
                  name: 'Server Owner',
                  email: 'admin@example.com',
                  isSuperAdmin: true,
                },
                usage: {
                  usedBytes: 10n * 1024n ** 3n,
                  reservedBytes: 0n,
                  remainingBytes: MAX_STORAGE_CAP_BYTES - 10n * 1024n ** 3n,
                },
                memberCount: 1,
                pendingInviteCount: 0,
              },
            ],
          }),
        updateHouseholdAllowance: (req) => {
          receivedPaths = [...(req.updateMask?.paths ?? [])]
          receivedCap = req.allowance?.storageCapBytes ?? 0n
          currentLimit = req.allowance?.memberLimit ?? currentLimit
          return create(UpdateHouseholdAllowanceResponseSchema, {
            household: {
              id: req.householdId,
              name: 'Owner Home',
              ownerUserId: 'admin-1',
              allowance: req.allowance,
            },
          })
        },
      },
    })

    const editBtn = await screen.findByRole('button', {
      name: 'Edit allowance',
    })
    fireEvent.click(editBtn)

    // Save is disabled when nothing has changed (never sends empty mask).
    const saveBtn = await screen.findByRole('button', { name: 'Save changes' })
    expect(saveBtn).toBeDisabled()

    expect(screen.getByText('No changes yet')).toBeInTheDocument()

    // Change only member limit; unlimited setup cap remains untouched.
    fireEvent.change(screen.getByLabelText('Member limit'), {
      target: { value: '8' },
    })
    expect(saveBtn).toBeEnabled()
    expect(screen.getByText('1 change: member limit')).toBeInTheDocument()

    const viewerCallsBefore = viewerCalls
    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(receivedPaths).toEqual(['member_limit'])
    })
    expect(receivedCap).toBe(MAX_STORAGE_CAP_BYTES)
    await waitFor(() => {
      expect(viewerCalls).toBeGreaterThan(viewerCallsBefore)
    })
  })

  it('summarizes the page, refreshes on R, and opens the allowance editor from the full table view', async () => {
    let listCalls = 0
    renderPortal({
      initialPath: '/admin/households',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholds: () => {
          listCalls += 1
          return create(ListHouseholdsResponseSchema, {
            households: [
              {
                household: {
                  id: 'house-full',
                  name: 'Full House',
                  ownerUserId: 'user-2',
                  allowance: {
                    storageCapBytes: 100n * 1024n ** 3n,
                    enabledApps: [App.PHOTOS],
                    memberLimit: 2,
                  },
                },
                owner: {
                  id: 'user-2',
                  name: 'Maya Patel',
                  email: 'maya@example.com',
                },
                usage: {
                  usedBytes: 120n * 1024n ** 3n,
                  reservedBytes: 0n,
                  remainingBytes: 0n,
                },
                memberCount: 2,
                pendingInviteCount: 1,
              },
            ],
          })
        },
      },
    })

    await screen.findByRole('button', { name: 'Edit allowance' })
    const aboveCap = screen.getByText('Above cap').closest('div')!
    expect(within(aboveCap).getByText('1')).toBeInTheDocument()
    const storageUsed = screen.getByText('Storage used').closest('div')!
    expect(within(storageUsed).getByText('120 GB')).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled()
    })
    const callsBefore = listCalls
    fireEvent.keyDown(window, { key: 'r' })
    await waitFor(() => {
      expect(listCalls).toBeGreaterThan(callsBefore)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Maximize Households' }))
    const fullView = await screen.findByRole('dialog', { name: 'Households' })
    expect(within(fullView).getByText('Full House')).toBeInTheDocument()

    // The hidden cap status column feeds filters only, so search never matches its words.
    const search = within(fullView).getByRole('textbox', {
      name: 'Search Households',
    })
    fireEvent.change(search, { target: { value: 'over' } })
    expect(
      await within(fullView).findByText('No rows match these filters.'),
    ).toBeInTheDocument()
    fireEvent.change(search, { target: { value: '' } })
    expect(await within(fullView).findByText('Full House')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'j' })
    fireEvent.keyDown(window, { key: 'Enter' })

    expect(
      await screen.findByText('Edit allowance: Full House'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Below the 3 members and pending invites already counted. New invites will be blocked.',
        { exact: false },
      ),
    ).toBeInTheDocument()

    // Reset puts the cap picker back on its preset, closing the custom amount.
    expect(screen.getByRole('button', { name: '100 GB' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }))
    const amount = await screen.findByLabelText('Custom storage cap')
    await waitFor(() => {
      expect(amount).toHaveFocus()
    })
    fireEvent.change(amount, { target: { value: '600' } })
    expect(amount).toHaveFocus()
    expect(screen.getByText('1 change: storage cap')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    await waitFor(() => {
      expect(
        screen.queryByLabelText('Custom storage cap'),
      ).not.toBeInTheDocument()
    })
    expect(screen.getByRole('button', { name: '100 GB' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('keeps the full table view open while it pages to the next households', async () => {
    const household = (id: string, name: string) => ({
      household: {
        id,
        name,
        ownerUserId: `owner-${id}`,
        allowance: {
          storageCapBytes: 100n * 1024n ** 3n,
          enabledApps: [App.PHOTOS],
          memberLimit: 2,
        },
      },
      usage: { usedBytes: 0n, reservedBytes: 0n, remainingBytes: 0n },
      memberCount: 1,
    })
    renderPortal({
      initialPath: '/admin/households',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholds: (req) =>
          req.pageToken === 'page-2'
            ? create(ListHouseholdsResponseSchema, {
                households: [household('house-2', 'Second Home')],
              })
            : create(ListHouseholdsResponseSchema, {
                households: [household('house-1', 'First Home')],
                nextPageToken: 'page-2',
              }),
      },
    })

    await screen.findByText('First Home')
    fireEvent.click(screen.getByRole('button', { name: 'Maximize Households' }))
    const fullView = await screen.findByRole('dialog', { name: 'Households' })

    fireEvent.click(within(fullView).getByRole('button', { name: 'Next' }))

    expect(await within(fullView).findByText('Second Home')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Households' })).toBe(fullView)
  })

  it('searches every household on the server, from its first page', async () => {
    const household = (id: string, name: string) => ({
      household: {
        id,
        name,
        ownerUserId: `owner-${id}`,
        allowance: {
          storageCapBytes: 100n * 1024n ** 3n,
          enabledApps: [App.PHOTOS],
          memberLimit: 2,
        },
      },
      usage: { usedBytes: 0n, reservedBytes: 0n, remainingBytes: 0n },
      memberCount: 1,
    })
    const requests: { query: string; pageToken: string }[] = []
    renderPortal({
      initialPath: '/admin/households',
      iamHandlers: {
        getViewer: () => superAdminViewer(),
        listHouseholds: (req) => {
          requests.push({ query: req.query, pageToken: req.pageToken })
          if (req.query === 'far') {
            return create(ListHouseholdsResponseSchema, {
              households: [household('house-9', 'Far Away Home')],
            })
          }
          return req.pageToken === 'page-2'
            ? create(ListHouseholdsResponseSchema, {
                households: [household('house-2', 'Second Home')],
              })
            : create(ListHouseholdsResponseSchema, {
                households: [household('house-1', 'First Home')],
                nextPageToken: 'page-2',
              })
        },
      },
    })

    await screen.findByText('First Home')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await screen.findByText('Second Home')

    fireEvent.change(screen.getByLabelText('Search households or owners'), {
      target: { value: 'far' },
    })

    expect(await screen.findByText('Far Away Home')).toBeInTheDocument()
    expect(requests.at(-1)).toEqual({ query: 'far', pageToken: '' })
  })
})
