import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  DeleteMediaFilesResponseSchema,
  ListMediaFilesResponseSchema,
  MediaFileSchema,
  type DeleteMediaFilesRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

function renderLibrary(
  options: { failIds?: string[]; failRequest?: boolean } = {},
) {
  let files: MessageInitShape<typeof MediaFileSchema>[] = [
    {
      id: 'file-dune',
      filename: 'dune.mov',
      sizeBytes: 1024n,
      match: {
        case: 'movie',
        value: { movieId: 'm-1', tmdbId: 1, title: 'Dune', releaseYear: 2021 },
      },
    },
    { id: 'file-home', filename: 'home-movie.mp4', sizeBytes: 1024n },
    { id: 'file-bear', filename: 'the-bear.mp4', sizeBytes: 1024n },
  ]
  const deletes: DeleteMediaFilesRequest[] = []
  renderPortal({
    initialPath: '/admin/cinema',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, { files }),
      deleteMediaFiles: (req) => {
        deletes.push(req)
        if (options.failRequest) {
          throw new ConnectError('gateway unavailable', Code.Unavailable)
        }
        const failed = req.mediaFileIds.filter((id) =>
          options.failIds?.includes(id),
        )
        const deleted = req.mediaFileIds.filter((id) => !failed.includes(id))
        files = files.filter((file) => !deleted.includes(file.id ?? ''))
        return create(DeleteMediaFilesResponseSchema, {
          deletedMediaFileIds: deleted,
          failures: failed.map((mediaFileId) => ({
            mediaFileId,
            message: 'gateway unavailable',
          })),
        })
      },
    },
  })
  return deletes
}

function selectRow(filename: string) {
  fireEvent.click(
    within(screen.getByRole('row', { name: new RegExp(filename) })).getByRole(
      'checkbox',
      { name: 'Select row' },
    ),
  )
}

async function askToDelete(filename: string) {
  fireEvent.click(
    await screen.findByRole('button', { name: `Actions for ${filename}` }),
  )
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }))
  return screen.findByRole('alertdialog', { name: `Delete ${filename}?` })
}

describe('Cinema file delete', () => {
  it('deletes only after confirming, then drops the file from the list', async () => {
    const deletes = renderLibrary()

    let dialog = await askToDelete('dune.mov')
    expect(
      within(dialog).getByText(
        'This frees its storage, and Dune (2021) leaves Cinema. Watch progress is kept.',
      ),
    ).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
    )
    expect(deletes).toHaveLength(0)
    expect(screen.getByText('dune.mov')).toBeInTheDocument()

    dialog = await askToDelete('dune.mov')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete file' }))

    await waitFor(() => expect(deletes).toHaveLength(1))
    expect(deletes[0]?.mediaFileIds).toEqual(['file-dune'])
    expect(await screen.findByText('Deleted dune.mov.')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByText('dune.mov')).not.toBeInTheDocument(),
    )
    expect(screen.getByText('home-movie.mp4')).toBeInTheDocument()
  })

  it('deletes the selected files after one confirmation and clears the selection', async () => {
    const deletes = renderLibrary()
    fireEvent.click(await screen.findByRole('tab', { name: 'Unmatched' }))
    await screen.findByText('home-movie.mp4')
    expect(
      screen.queryByRole('button', { name: 'Delete selected' }),
    ).not.toBeInTheDocument()

    selectRow('home-movie.mp4')
    selectRow('the-bear.mp4')
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))

    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete 2 files?',
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete 2 files' }),
    )

    expect(await screen.findByText('Deleted 2 files.')).toBeInTheDocument()
    // Both files go in one request.
    expect(deletes.map((d) => d.mediaFileIds)).toEqual([
      ['file-home', 'file-bear'],
    ])
    await waitFor(() =>
      expect(screen.queryByText('the-bear.mp4')).not.toBeInTheDocument(),
    )
    expect(screen.queryByText('home-movie.mp4')).not.toBeInTheDocument()
    expect(screen.queryByText(/selected/)).not.toBeInTheDocument()
  })

  it('keeps failed files selected and in the dialog so a retry only deletes those', async () => {
    const deletes = renderLibrary({ failIds: ['file-home'] })
    fireEvent.click(await screen.findByRole('tab', { name: 'Unmatched' }))
    await screen.findByText('home-movie.mp4')

    selectRow('the-bear.mp4')
    selectRow('home-movie.mp4')
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete 2 files?',
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete 2 files' }),
    )

    expect(
      await screen.findByText('Could not delete 1 of 2 files.'),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('alertdialog', {
        name: 'Delete home-movie.mp4?',
      }),
    ).toBeInTheDocument()
    expect(screen.getByText('gateway unavailable')).toBeInTheDocument()
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    expect(deletes.map((d) => d.mediaFileIds)).toEqual([
      ['file-home', 'file-bear'],
    ])
  })

  it('keeps every file when the whole request fails', async () => {
    const deletes = renderLibrary({ failRequest: true })
    fireEvent.click(await screen.findByRole('tab', { name: 'Unmatched' }))
    await screen.findByText('home-movie.mp4')

    selectRow('the-bear.mp4')
    selectRow('home-movie.mp4')
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete 2 files?',
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete 2 files' }),
    )

    expect(
      await screen.findByText('Could not delete 2 of 2 files.'),
    ).toBeInTheDocument()
    expect(deletes).toHaveLength(1)
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    expect(
      screen.getByRole('alertdialog', { name: 'Delete 2 files?' }),
    ).toBeInTheDocument()
  })
})
