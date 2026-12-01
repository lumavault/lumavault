import { create, type MessageInitShape } from '@bufbuild/protobuf'
import {
  DeleteMediaFileResponseSchema,
  ListMediaFilesResponseSchema,
  MediaFileSchema,
  type DeleteMediaFileRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

function renderLibrary() {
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
  ]
  const deletes: DeleteMediaFileRequest[] = []
  renderPortal({
    initialPath: '/admin/cinema',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, { files }),
      deleteMediaFile: (req) => {
        deletes.push(req)
        files = files.filter((file) => file.id !== req.mediaFileId)
        return create(DeleteMediaFileResponseSchema, {})
      },
    },
  })
  return deletes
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
    expect(deletes[0]?.mediaFileId).toBe('file-dune')
    expect(await screen.findByText('Deleted dune.mov.')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByText('dune.mov')).not.toBeInTheDocument(),
    )
    expect(screen.getByText('home-movie.mp4')).toBeInTheDocument()
  })
})
