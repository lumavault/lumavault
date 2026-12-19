import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { ListMediaFilesResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  GetLibraryStorageResponseSchema,
  LibraryStorageSchema,
  ListSourcesResponseSchema,
  SetLibraryStorageCapResponseSchema,
  type SetLibraryStorageCapRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

const GIB = 1024n * 1024n * 1024n

type StorageInit = MessageInitShape<typeof LibraryStorageSchema>

const CAPPED: StorageInit = {
  capBytes: 1000n * GIB,
  storedBytes: 400n * GIB,
  handUploadsInFlightBytes: 50n * GIB,
  downloadsInFlightBytes: 50n * GIB,
}

function renderStorage(
  options: { storage?: StorageInit; setError?: ConnectError } = {},
) {
  let storage = options.storage ?? CAPPED
  const calls = { set: [] as SetLibraryStorageCapRequest[] }
  renderPortal({
    initialPath: '/admin/cinema?tab=settings',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, {}),
    },
    sourcesHandlers: {
      listSources: () => create(ListSourcesResponseSchema, {}),
      getLibraryStorage: () =>
        create(GetLibraryStorageResponseSchema, { storage }),
      setLibraryStorageCap: (req) => {
        calls.set.push(req)
        if (options.setError) throw options.setError
        storage = { ...storage, capBytes: req.capBytes }
        return create(SetLibraryStorageCapResponseSchema, { storage })
      },
    },
  })
  return calls
}

function storageCard() {
  const card = screen
    .getByText('Storage', { selector: '[data-slot="card-title"]' })
    .closest<HTMLElement>('[data-slot="card"]')
  if (!card) throw new Error('Storage card not found')
  return within(card)
}

async function openEditDialog() {
  await screen.findByText('500 GB of 1000 GB used')
  fireEvent.click(storageCard().getByRole('button', { name: 'Edit cap' }))
  return within(await screen.findByRole('dialog', { name: 'Edit storage cap' }))
}

describe('Cinema storage card', () => {
  it('shows usage against the cap, split into its three parts', async () => {
    renderStorage()

    expect(await screen.findByText('500 GB of 1000 GB used')).toBeVisible()
    const card = storageCard()
    expect(card.getByText('50% used')).toBeInTheDocument()
    expect(card.getByRole('img', { name: 'Library usage' })).toBeVisible()
    expect(card.getByText('Stored')).toBeInTheDocument()
    expect(card.getByText('400 GB')).toBeInTheDocument()
    expect(card.getByText('Hand uploads in flight')).toBeInTheDocument()
    expect(card.getByText('Downloads in flight')).toBeInTheDocument()
    expect(card.getAllByText('50 GB')).toHaveLength(2)
  })

  it('marks the library full at the cap', async () => {
    renderStorage({ storage: { ...CAPPED, capBytes: 500n * GIB } })

    expect(await screen.findByText('500 GB of 500 GB used')).toBeVisible()
    expect(storageCard().getByText('Full')).toBeInTheDocument()
  })

  it('shows usage with no cap', async () => {
    renderStorage({ storage: { ...CAPPED, capBytes: undefined } })

    expect(await screen.findByText('500 GB used')).toBeVisible()
    expect(storageCard().getByText('No cap')).toBeInTheDocument()
  })

  it('opens the cap dialog with the E key once usage has loaded', async () => {
    renderStorage()
    await screen.findByText('500 GB of 1000 GB used')
    expect(
      storageCard().getByRole('button', { name: 'Edit cap' }),
    ).toHaveAttribute('aria-keyshortcuts', 'E')

    fireEvent.keyDown(window, { key: 'e' })

    expect(
      await screen.findByRole('dialog', { name: 'Edit storage cap' }),
    ).toBeInTheDocument()
  })

  it('sums usage into the stat strip under the page header', async () => {
    renderStorage()
    await screen.findByText('500 GB of 1000 GB used')

    expect(
      screen.getByRole('meter', { name: 'Library storage used' }),
    ).toHaveAttribute('aria-valuenow', '50')
    expect(screen.getByText('of 1000 GB · 50%')).toBeInTheDocument()
  })

  it('sets the cap in GiB', async () => {
    const calls = renderStorage()
    const dialog = await openEditDialog()

    const input = dialog.getByLabelText('Cap (GiB)')
    expect(input).toHaveValue('1000')
    fireEvent.change(input, { target: { value: '2048' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save cap' }))

    expect(await screen.findByText('Cap set to 2 TB.')).toBeInTheDocument()
    expect(calls.set[0]?.capBytes).toBe(2048n * GIB)
    expect(await screen.findByText('500 GB of 2 TB used')).toBeVisible()
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
  })

  it('clears the cap', async () => {
    const calls = renderStorage()
    const dialog = await openEditDialog()

    fireEvent.click(dialog.getByRole('checkbox', { name: 'No cap' }))
    expect(dialog.getByLabelText('Cap (GiB)')).toBeDisabled()
    fireEvent.click(dialog.getByRole('button', { name: 'Save cap' }))

    expect(await screen.findByText('Cap removed.')).toBeInTheDocument()
    expect(calls.set).toHaveLength(1)
    expect(calls.set[0]?.capBytes).toBeUndefined()
    expect(await screen.findByText('500 GB used')).toBeVisible()
  })

  it('does not call the server for a cap that is not a whole number', async () => {
    const calls = renderStorage()
    const dialog = await openEditDialog()

    fireEvent.change(dialog.getByLabelText('Cap (GiB)'), {
      target: { value: '1.5' },
    })
    fireEvent.click(dialog.getByRole('button', { name: 'Save cap' }))

    expect(
      await dialog.findByText('Enter a whole number of GiB greater than 0.'),
    ).toBeInTheDocument()
    expect(calls.set).toHaveLength(0)
  })

  it('keeps the dialog open with the reason when saving fails', async () => {
    const calls = renderStorage({
      setError: new ConnectError('cap too large', Code.InvalidArgument),
    })
    const dialog = await openEditDialog()

    fireEvent.click(dialog.getByRole('button', { name: 'Save cap' }))

    expect(await dialog.findByText('cap too large')).toBeInTheDocument()
    expect(calls.set).toHaveLength(1)
    expect(
      screen.getByRole('dialog', { name: 'Edit storage cap' }),
    ).toBeVisible()
  })
})
