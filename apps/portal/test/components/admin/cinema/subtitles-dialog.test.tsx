import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import type { UploadOptions } from '@lumavault/sdk'
import {
  AddSubtitleTrackResponseSchema,
  DeleteSubtitleTracksResponseSchema,
  ListMediaFilesResponseSchema,
  ListSubtitleTracksResponseSchema,
  MediaFileSchema,
  SubtitleTrackSchema,
  type AddSubtitleTrackRequest,
  type DeleteSubtitleTracksRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  App,
  CancelUploadResponseSchema,
  PrepareUploadResponseSchema,
  type CancelUploadRequest,
  type PrepareUploadRequest,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Namespace } from '@lumavault/sdk/gen/lumavault/v1/storage_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { uploadMock, MANIFEST_HASH } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  MANIFEST_HASH: 'c'.repeat(64),
}))

vi.mock('@lumavault/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lumavault/sdk')>()
  return {
    ...actual,
    LumaVaultClient: class {
      prepareUpload = async (input: Blob | Uint8Array) => ({
        input,
        manifestHash: MANIFEST_HASH,
      })
      upload = uploadMock
    },
  }
})

interface HarnessOptions {
  initialTracks?: MessageInitShape<typeof SubtitleTrackSchema>[]
  failAdd?: boolean
}

function renderSubtitlesHarness(options: HarnessOptions = {}) {
  const files: MessageInitShape<typeof MediaFileSchema>[] = [
    {
      id: 'file-dune',
      filename: 'dune.mov',
      sizeBytes: 1024n,
      match: {
        case: 'movie',
        value: { movieId: 'm-1', tmdbId: 1, title: 'Dune', releaseYear: 2021 },
      },
    },
    { id: 'file-unmatched', filename: 'unmatched.mp4', sizeBytes: 1024n },
  ]
  let tracks: MessageInitShape<typeof SubtitleTrackSchema>[] = [
    ...(options.initialTracks ?? []),
  ]
  const calls = {
    prepare: [] as PrepareUploadRequest[],
    cancel: [] as CancelUploadRequest[],
    add: [] as AddSubtitleTrackRequest[],
    del: [] as DeleteSubtitleTracksRequest[],
  }

  renderPortal({
    initialPath: '/admin/cinema',
    iamHandlers: {
      getViewer: () => superAdminViewer(),
      prepareUpload: (req) => {
        calls.prepare.push(req)
        return create(PrepareUploadResponseSchema, {
          reservationId: `res-${calls.prepare.length}`,
          uploadTicket: `ticket-${calls.prepare.length}`,
        })
      },
      cancelUpload: (req) => {
        calls.cancel.push(req)
        return create(CancelUploadResponseSchema, {})
      },
    },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, { files }),
      listSubtitleTracks: () =>
        create(ListSubtitleTracksResponseSchema, { tracks }),
      addSubtitleTrack: (req) => {
        calls.add.push(req)
        if (options.failAdd) {
          throw new ConnectError('invalid vtt', Code.InvalidArgument)
        }
        const track: MessageInitShape<typeof SubtitleTrackSchema> = {
          id: `sub-${calls.add.length}`,
          language: req.language,
          label: req.label,
          isDefault: req.isDefault,
          isForced: req.isForced,
          url: `http://gw.test/v1/stream/${req.objectId}`,
        }
        tracks = [...tracks, track]
        return create(AddSubtitleTrackResponseSchema, { track })
      },
      deleteSubtitleTracks: (req) => {
        calls.del.push(req)
        tracks = tracks.filter(
          (t) => !req.subtitleTrackIds.includes(t.id ?? ''),
        )
        return create(DeleteSubtitleTracksResponseSchema, {})
      },
    },
  })

  return calls
}

async function openSubtitlesDialog(filename: string) {
  fireEvent.click(
    await screen.findByRole('button', { name: `Actions for ${filename}` }),
  )
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Subtitles…' }))
  return screen.findByRole('dialog', { name: `Subtitles for ${filename}` })
}

beforeEach(() => {
  uploadMock.mockReset()
  uploadMock.mockImplementation(
    async (_prepared: { input: Uint8Array }, _opts: UploadOptions) => ({
      id: 'obj-sub-1',
    }),
  )
})

describe('SubtitlesDialog', () => {
  it('uploads a .vtt file with empty File.type using explicit text/vtt MIME type on an unmatched file', async () => {
    const calls = renderSubtitlesHarness()
    const dialog = await openSubtitlesDialog('unmatched.mp4')
    expect(
      await within(dialog).findByText('No subtitle tracks yet.'),
    ).toBeInTheDocument()

    const vttBody = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n'
    const file = new File([vttBody], 'Unmatched.en.forced.vtt', { type: '' })
    const fileInput = within(dialog).getByLabelText('Subtitle file')
    fireEvent.change(fileInput, { target: { files: [file] } })

    expect(within(dialog).getByLabelText('Language')).toHaveValue('en')
    expect(within(dialog).getByLabelText('Label')).toHaveValue(
      'English (Forced)',
    )

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Upload subtitle' }),
    )

    await waitFor(() => expect(calls.add).toHaveLength(1))
    expect(calls.prepare[0]).toMatchObject({
      app: App.CINEMA,
      sharedLibrary: true,
      sizeBytes: BigInt(new TextEncoder().encode(vttBody).byteLength),
      manifestHash: MANIFEST_HASH,
    })
    expect(uploadMock).toHaveBeenCalledWith(
      { input: expect.any(Uint8Array), manifestHash: MANIFEST_HASH },
      expect.objectContaining({
        namespace: Namespace.CINEMA,
        ticket: 'ticket-1',
        filename: 'Unmatched.en.forced.vtt',
        mimeType: 'text/vtt',
      }),
    )
    expect(calls.add[0]).toMatchObject({
      mediaFileId: 'file-unmatched',
      reservationId: 'res-1',
      objectId: 'obj-sub-1',
      language: 'en',
      label: 'English (Forced)',
      isDefault: false,
      isForced: true,
    })
    expect(
      await within(dialog).findByText('English (Forced)'),
    ).toBeInTheDocument()
  })

  it('converts an .srt file before reserving its converted WebVTT byte size and uploads text/vtt', async () => {
    const calls = renderSubtitlesHarness()
    const dialog = await openSubtitlesDialog('dune.mov')

    const srt = '1\n00:00:01,000 --> 00:00:02,500\nSpice must flow\n'
    const file = new File([srt], 'Dune.2021.es.srt', { type: '' })
    fireEvent.change(within(dialog).getByLabelText('Subtitle file'), {
      target: { files: [file] },
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Upload subtitle' }),
    )

    await waitFor(() => expect(calls.add).toHaveLength(1))
    const expectedVtt =
      'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nSpice must flow\n'
    const expectedBytes = new TextEncoder().encode(expectedVtt)
    expect(calls.prepare[0]?.sizeBytes).toBe(BigInt(expectedBytes.byteLength))
    expect(expectedBytes.byteLength).toBeGreaterThan(file.size)

    const [uploaded, uploadOpts] = uploadMock.mock.calls[0] as [
      { input: Uint8Array },
      UploadOptions,
    ]
    expect(new TextDecoder().decode(uploaded.input)).toBe(expectedVtt)
    expect(uploadOpts).toMatchObject({
      filename: 'Dune.2021.es.vtt',
      mimeType: 'text/vtt',
    })
    expect(await within(dialog).findByText('Spanish')).toBeInTheDocument()
  })

  it('cancels the upload reservation when AddSubtitleTrack fails', async () => {
    const calls = renderSubtitlesHarness({ failAdd: true })
    const dialog = await openSubtitlesDialog('dune.mov')

    const file = new File(
      ['WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n'],
      'dune.en.vtt',
      {
        type: '',
      },
    )
    fireEvent.change(within(dialog).getByLabelText('Subtitle file'), {
      target: { files: [file] },
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Upload subtitle' }),
    )

    await waitFor(() => expect(calls.cancel).toHaveLength(1))
    expect(calls.cancel[0]?.reservationId).toBe('res-1')
    expect(await within(dialog).findByText(/invalid vtt/i)).toBeInTheDocument()
  })

  it('requires confirmation before deleting a subtitle track', async () => {
    const calls = renderSubtitlesHarness({
      initialTracks: [
        {
          id: 'sub-existing',
          language: 'en',
          label: 'English',
          isDefault: true,
          isForced: false,
          url: 'http://gw.test/v1/stream/obj-1',
        },
      ],
    })
    const dialog = await openSubtitlesDialog('dune.mov')
    expect(await within(dialog).findByText('English')).toBeInTheDocument()

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete English' }),
    )
    let confirm = await screen.findByRole('alertdialog', {
      name: 'Delete English?',
    })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
    )
    expect(calls.del).toHaveLength(0)

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete English' }),
    )
    confirm = await screen.findByRole('alertdialog', {
      name: 'Delete English?',
    })
    fireEvent.click(
      within(confirm).getByRole('button', { name: 'Delete subtitle' }),
    )

    await waitFor(() => expect(calls.del).toHaveLength(1))
    expect(calls.del[0]?.subtitleTrackIds).toEqual(['sub-existing'])
    await waitFor(() =>
      expect(within(dialog).queryByText('English')).not.toBeInTheDocument(),
    )
  })

  it('selects all subtitle tracks, lets you deselect one to keep, and bulk deletes the rest', async () => {
    const calls = renderSubtitlesHarness({
      initialTracks: [
        {
          id: 'sub-en',
          language: 'en',
          label: 'English',
          isDefault: true,
          isForced: false,
          url: 'http://gw.test/v1/stream/obj-en',
        },
        {
          id: 'sub-fr',
          language: 'fr',
          label: 'French',
          isDefault: false,
          isForced: false,
          url: 'http://gw.test/v1/stream/obj-fr',
        },
        {
          id: 'sub-de',
          language: 'de',
          label: 'German',
          isDefault: false,
          isForced: false,
          url: 'http://gw.test/v1/stream/obj-de',
        },
      ],
    })
    const dialog = await openSubtitlesDialog('dune.mov')
    expect(await within(dialog).findByText('English')).toBeInTheDocument()

    fireEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Select all subtitles' }),
    )
    fireEvent.click(
      within(dialog).getByRole('checkbox', { name: 'Select English' }),
    )
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Delete selected (2)' }),
    )

    const confirm = await screen.findByRole('alertdialog', {
      name: 'Delete 2 subtitle tracks?',
    })
    fireEvent.click(
      within(confirm).getByRole('button', { name: 'Delete 2 subtitles' }),
    )

    // Both tracks go in one request.
    await waitFor(() => expect(calls.del).toHaveLength(1))
    expect(calls.del[0]?.subtitleTrackIds).toEqual(['sub-fr', 'sub-de'])
    await waitFor(() =>
      expect(within(dialog).queryByText('French')).not.toBeInTheDocument(),
    )
    expect(within(dialog).queryByText('German')).not.toBeInTheDocument()
    expect(within(dialog).getByText('English')).toBeInTheDocument()
  })
})
