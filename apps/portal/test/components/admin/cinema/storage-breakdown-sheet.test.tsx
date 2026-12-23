import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  ListMediaFilesResponseSchema,
  QualityTier,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  GetMediaFileStorageResponseSchema,
  VideoCodec,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

const MIB = 1024n ** 2n

async function openBreakdown(
  storage:
    MessageInitShape<typeof GetMediaFileStorageResponseSchema> | ConnectError,
) {
  const requested: string[] = []
  renderPortal({
    initialPath: '/admin/cinema',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () =>
        create(ListMediaFilesResponseSchema, {
          files: [
            {
              id: 'file-dune',
              filename: 'dune.mkv',
              sizeBytes: 1000n * MIB,
              match: {
                case: 'movie',
                value: { movieId: 'm-1', title: 'Dune', releaseYear: 2021 },
              },
            },
          ],
        }),
    },
    sourcesHandlers: {
      getMediaFileStorage: (req) => {
        requested.push(req.mediaFileId)
        if (storage instanceof ConnectError) throw storage
        return create(GetMediaFileStorageResponseSchema, storage)
      },
    },
  })
  return { sheet: await openSheet(), requested }
}

async function openSheet() {
  fireEvent.click(
    await screen.findByRole('button', { name: 'Actions for dune.mkv' }),
  )
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Storage…' }))
  return within(await screen.findByRole('dialog', { name: 'Dune (2021)' }))
}

describe('StorageBreakdownSheet', () => {
  it('lists copies, fallbacks and subtitles in sections with subtotals', async () => {
    const { sheet, requested } = await openBreakdown({
      totalBytes: 1002n * MIB,
      objects: [
        {
          sizeBytes: 600n * MIB,
          object: {
            case: 'video',
            value: {
              codec: VideoCodec.HEVC,
              tier: QualityTier.QUALITY_TIER_4K,
            },
          },
        },
        {
          sizeBytes: 200n * MIB,
          object: {
            case: 'video',
            value: {
              isCopy: true,
              codec: VideoCodec.H264,
              tier: QualityTier.QUALITY_TIER_1080P,
            },
          },
        },
        {
          sizeBytes: 50n * MIB,
          object: { case: 'video', value: { isCopy: true } },
        },
        { sizeBytes: 20n * MIB, object: { case: 'mp4', value: {} } },
        {
          sizeBytes: 80n * MIB,
          object: {
            case: 'audio',
            value: { language: 'en', codec: 'eac3', channels: 6 },
          },
        },
        {
          sizeBytes: 30n * MIB,
          object: {
            case: 'audio',
            value: {
              language: 'en',
              codec: 'eac3',
              channels: 6,
              isAacFallback: true,
            },
          },
        },
        {
          sizeBytes: 10n * MIB,
          object: {
            case: 'audio',
            value: { label: 'Commentary', codec: 'aac', channels: 2 },
          },
        },
        {
          sizeBytes: 9n * MIB,
          object: {
            case: 'subtitle',
            value: { language: 'es', label: 'Spanish', isForced: true },
          },
        },
        {
          sizeBytes: 2n * MIB,
          object: {
            case: 'subtitle',
            value: {
              language: 'en',
              label: 'English (Forced)',
              isForced: true,
            },
          },
        },
        { sizeBytes: 1n * MIB, object: { case: 'subtitle', value: {} } },
      ],
    })

    await sheet.findByRole('region', { name: 'Video' })
    expect(requested).toEqual(['file-dune'])
    expect(sheet.getByText('1002 MB')).toBeInTheDocument()

    const section = (name: string) => {
      const region = sheet.getByRole('region', { name })
      return {
        subtotal:
          within(region).getByRole('heading').nextElementSibling?.textContent,
        rows: within(region)
          .getAllByRole('listitem')
          .map((row) => [...row.children].map((cell) => cell.textContent)),
      }
    }
    expect(section('Video')).toEqual({
      subtotal: '870 MB',
      rows: [
        ['Original, 4K HEVC', '600 MB'],
        ['1080p copy, H.264', '200 MB'],
        ['Copy', '50 MB'],
        ['Whole MP4', '20 MB'],
      ],
    })
    expect(section('Audio')).toEqual({
      subtotal: '120 MB',
      rows: [
        ['English, 5.1 E-AC-3', '80 MB'],
        ['AAC fallback', '30 MB'],
        ['Commentary, stereo AAC', '10 MB'],
      ],
    })
    expect(section('Subtitles')).toEqual({
      subtotal: '12 MB',
      rows: [
        ['Spanish, forced', '9 MB'],
        ['English (Forced)', '2 MB'],
        ['Unknown language', '1 MB'],
      ],
    })
  })

  it('reads the sizes again each time it opens', async () => {
    const { sheet, requested } = await openBreakdown({ totalBytes: 5n * MIB })
    await sheet.findByText('5 MB')
    fireEvent.click(sheet.getByRole('button', { name: 'Close' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    await openSheet()
    await waitFor(() => expect(requested).toHaveLength(2))
  })

  it('shows the error when the breakdown cannot load', async () => {
    const { sheet } = await openBreakdown(
      new ConnectError('media file not found', Code.NotFound),
    )
    expect(await sheet.findByText('media file not found')).toBeInTheDocument()
  })
})
