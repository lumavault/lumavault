import { create } from '@bufbuild/protobuf'
import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'
import {
  ApiKeyKind,
  CreateApiKeyResponseSchema,
  ListApiKeysResponseSchema,
  RevokeApiKeyResponseSchema,
  type CreateApiKeyRequest,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it, vi } from 'vitest'

const DAY_MS = 24 * 60 * 60 * 1000
const owner = { id: 'admin-1', name: 'Root Admin', email: 'root@example.com' }

function daysFromNow(days: number) {
  return timestampFromDate(new Date(Date.now() + days * DAY_MS))
}

function renderApiKeysPage() {
  const keys = [
    {
      id: 'key-ingest',
      name: 'Cinema ingest',
      description: 'Laptop ingest tool',
      shortId: 'ingest01',
      kind: ApiKeyKind.SUPER_ADMIN,
      owner,
      createdAt: daysFromNow(-30),
      expiresAt: daysFromNow(5),
    },
    {
      id: 'key-old',
      name: 'Old downloader',
      description: '',
      shortId: 'old00001',
      kind: ApiKeyKind.DOWNLOADER,
      owner,
      createdAt: daysFromNow(-200),
      expiresAt: daysFromNow(-1),
      lastUsedAt: daysFromNow(-2),
    },
  ]
  const createRequests: CreateApiKeyRequest[] = []

  renderPortal({
    initialPath: '/admin/api-keys',
    iamHandlers: {
      getViewer: () => superAdminViewer(),
      listApiKeys: () =>
        create(ListApiKeysResponseSchema, { apiKeys: [...keys] }),
      createApiKey: (req) => {
        createRequests.push(req)
        keys.unshift({
          id: 'key-new',
          name: req.name,
          description: req.description,
          shortId: 'newkey01',
          kind: req.kind,
          owner,
          createdAt: timestampFromDate(new Date()),
          expiresAt: req.expiresAt!,
        })
        return create(CreateApiKeyResponseSchema, {
          key: 'lvk_newkey01_full-secret-value',
        })
      },
      revokeApiKey: (req) => {
        const idx = keys.findIndex((k) => k.id === req.apiKeyId)
        if (idx >= 0) keys.splice(idx, 1)
        return create(RevokeApiKeyResponseSchema, {})
      },
    },
  })

  return { createRequests }
}

async function pickKind(label: 'Downloader' | 'Super-Admin') {
  fireEvent.click(await screen.findByRole('combobox', { name: 'Kind' }))
  const option = await screen.findByRole('option', { name: label })
  // The list selects the highlighted item, so point at it first as a mouse would.
  fireEvent.pointerMove(option)
  fireEvent.mouseMove(option)
  fireEvent.click(option)
  await waitFor(() => {
    expect(screen.getByRole('combobox', { name: 'Kind' })).toHaveTextContent(
      label,
    )
  })
}

describe('Super-Admin API keys route (/admin/api-keys)', () => {
  it('lists keys by short id with expiry badges', async () => {
    renderApiKeysPage()

    const ingestRow = (await screen.findByText('Cinema ingest')).closest('tr')!
    expect(within(ingestRow).getByText('lvk_ingest01')).toBeInTheDocument()
    expect(within(ingestRow).getByText('Root Admin')).toBeInTheDocument()
    expect(within(ingestRow).getByText('Expires soon')).toBeInTheDocument()
    expect(within(ingestRow).getByText('Never')).toBeInTheDocument()

    const oldRow = screen.getByText('Old downloader').closest('tr')!
    expect(within(oldRow).getByText('Expired')).toBeInTheDocument()
    expect(within(ingestRow).getByText('Super-Admin')).toBeInTheDocument()
    expect(within(oldRow).getByText('Downloader')).toBeInTheDocument()
  })

  it('creates a key, shows it once, and lists only its short id', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    const { createRequests } = renderApiKeysPage()
    await screen.findByText('Cinema ingest')

    fireEvent.click(screen.getByRole('button', { name: 'New API key' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Create key' }))
    expect(await screen.findByLabelText('Name')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(await screen.findByText('Pick a kind.')).toBeInTheDocument()

    await pickKind('Super-Admin')
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: '  Media scanner  ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))

    const keyBox = await screen.findByLabelText('API key')
    expect(keyBox).not.toHaveTextContent('lvk_newkey01_full-secret-value')
    expect(screen.getByText(/It will not be shown again/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show API key' }))
    expect(keyBox).toHaveTextContent('lvk_newkey01_full-secret-value')
    fireEvent.click(screen.getByRole('button', { name: 'Copy API key' }))
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('lvk_newkey01_full-secret-value')
    })

    expect(createRequests).toHaveLength(1)
    expect(createRequests[0]!.name).toBe('Media scanner')
    expect(createRequests[0]!.kind).toBe(ApiKeyKind.SUPER_ADMIN)
    const expires = timestampDate(createRequests[0]!.expiresAt!)
    const sixMonths = new Date()
    sixMonths.setMonth(sixMonths.getMonth() + 6)
    expect(expires.toDateString()).toBe(sixMonths.toDateString())

    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => {
      expect(screen.queryByLabelText('API key')).not.toBeInTheDocument()
    })
    const newRow = screen.getByText('Media scanner').closest('tr')!
    expect(within(newRow).getByText('lvk_newkey01')).toBeInTheDocument()
    expect(
      screen.queryByText('lvk_newkey01_full-secret-value'),
    ).not.toBeInTheDocument()
  })

  it('creates a key that never expires', async () => {
    const { createRequests } = renderApiKeysPage()
    await screen.findByText('Cinema ingest')

    fireEvent.click(screen.getByRole('button', { name: 'New API key' }))
    await pickKind('Super-Admin')
    fireEvent.change(await screen.findByLabelText('Name'), {
      target: { value: 'Forever' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Never expires' }))
    await waitFor(() => {
      expect(screen.queryByLabelText('Expires')).not.toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))

    await screen.findByLabelText('API key')
    expect(createRequests[0]!.expiresAt).toBeUndefined()
  })

  it('creates a downloader key that never expires by default', async () => {
    const { createRequests } = renderApiKeysPage()
    await screen.findByText('Cinema ingest')

    fireEvent.click(screen.getByRole('button', { name: 'New API key' }))
    await pickKind('Downloader')
    expect(
      screen.getByRole('checkbox', { name: 'Never expires' }),
    ).toBeChecked()
    expect(screen.queryByLabelText('Expires')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'NAS downloader' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))

    await screen.findByLabelText('API key')
    expect(createRequests[0]).toMatchObject({
      name: 'NAS downloader',
      kind: ApiKeyKind.DOWNLOADER,
    })
    expect(createRequests[0]!.expiresAt).toBeUndefined()
  })

  it('revokes a key and removes it from the list', async () => {
    renderApiKeysPage()
    await screen.findByText('Old downloader')

    const oldRow = screen.getByText('Old downloader').closest('tr')!
    fireEvent.click(within(oldRow).getByRole('button', { name: 'Revoke' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke key' }))

    await waitFor(() => {
      expect(screen.queryByText('Old downloader')).not.toBeInTheDocument()
    })
    expect(screen.getByText('Cinema ingest')).toBeInTheDocument()
  })

  it('opens the key form with C, picks an expiry preset, and masks only the secret', async () => {
    const { createRequests } = renderApiKeysPage()
    await screen.findByText('Cinema ingest')
    expect(
      screen.getByRole('button', { name: 'Maximize API keys' }),
    ).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'c' })
    await pickKind('Super-Admin')
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Short lived' },
    })
    const sixMonths = screen.getByRole('button', { name: '6 months' })
    expect(sixMonths).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: '30 days' }))
    expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(sixMonths).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))

    const keyBox = await screen.findByLabelText('API key')
    expect(keyBox).toHaveTextContent('lvk_newkey01_')
    expect(keyBox).not.toHaveTextContent('full-secret-value')

    const expected = new Date()
    expected.setDate(expected.getDate() + 30)
    const expires = timestampDate(createRequests[0]!.expiresAt!)
    expect(expires.toDateString()).toBe(expected.toDateString())
  })

  it('searches the full view by visible text, not raw timestamps', async () => {
    renderApiKeysPage()
    await screen.findByText('Cinema ingest')

    fireEvent.click(screen.getByRole('button', { name: 'Maximize API keys' }))
    const fullView = await screen.findByRole('dialog', { name: 'API keys' })
    const search = within(fullView).getByRole('textbox', {
      name: 'Search API keys',
    })

    // These digits appear only in the raw epoch seconds behind the date cells.
    const epochDigits = String(daysFromNow(-30).seconds).slice(0, 5)
    fireEvent.change(search, { target: { value: epochDigits } })
    expect(
      await within(fullView).findByText('No rows match these filters.'),
    ).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'ingest' } })
    expect(
      await within(fullView).findByText('Cinema ingest'),
    ).toBeInTheDocument()
    expect(
      within(fullView).queryByText('Old downloader'),
    ).not.toBeInTheDocument()
  })
})
