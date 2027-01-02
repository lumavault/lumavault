import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  CopyKind,
  GetCopyStatsResponseSchema,
  ListSourcesResponseSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { screen, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

const GIB = 1024n ** 3n

async function renderCopies(
  stats: MessageInitShape<typeof GetCopyStatsResponseSchema> | ConnectError,
) {
  renderPortal({
    initialPath: '/admin/cinema?tab=settings',
    iamHandlers: { getViewer: () => superAdminViewer() },
    sourcesHandlers: {
      listSources: () => create(ListSourcesResponseSchema, {}),
      getCopyStats: () => {
        if (stats instanceof ConnectError) throw stats
        return create(GetCopyStatsResponseSchema, stats)
      },
    },
  })
  const title = await screen.findByText('Quality copies', {
    selector: '[data-slot="card-title"]',
  })
  return within(title.closest<HTMLElement>('[data-slot="card"]')!)
}

function statValue(
  card: Awaited<ReturnType<typeof renderCopies>>,
  label: string,
) {
  return card.getByText(label).nextElementSibling?.textContent
}

describe('CopiesCard', () => {
  it('shows the counts, the failed copies by title and the Dolby Vision 5 titles', async () => {
    const card = await renderCopies({
      waitingTitles: 214,
      uncheckedTitles: 4,
      copyBytes: 412n * GIB,
      failed: [
        {
          displayTitle: 'Dune (2021)',
          kinds: [CopyKind.H264_1080P, CopyKind.H264_720P],
        },
        { displayTitle: 'Severance S01E02', kinds: [CopyKind.H264_480P] },
        {
          displayTitle: 'Sicario (2015)',
          kinds: [CopyKind.HEVC_1080P, CopyKind.HEVC_720P],
        },
      ],
      dolbyVision5Titles: ['The Batman (2022)'],
    })

    const failed = within(
      await card.findByRole('region', { name: 'Failed copies' }),
    )
    expect(statValue(card, 'Titles waiting')).toBe('214')
    expect(statValue(card, 'Failed')).toBe('3')
    expect(statValue(card, 'Space used')).toBe('412 GB')
    expect(card.getByText('4 titles not checked yet')).toBeInTheDocument()
    expect(
      failed.getAllByRole('listitem').map((item) => item.textContent),
    ).toEqual([
      'Dune (2021)1080p720p',
      'Severance S01E02480p',
      'Sicario (2015)1080p HEVC720p HEVC',
    ])
    const heldBack = within(
      card.getByRole('region', { name: 'Dolby Vision 5, no copies made' }),
    )
    expect(heldBack.getByText('The Batman (2022)')).toBeInTheDocument()
  })

  it('leaves out the lists and the note when there is nothing in them', async () => {
    const card = await renderCopies({ waitingTitles: 3 })
    expect(await card.findByText('Titles waiting')).toBeInTheDocument()
    expect(card.queryByRole('region')).not.toBeInTheDocument()
    expect(card.queryByText(/not checked yet/)).not.toBeInTheDocument()
  })

  it('shows the tracks waiting for a stereo fallback apart from those that cannot get one', async () => {
    const card = await renderCopies({
      waitingTitles: 3,
      stereoFallbackWaitingTracks: 2,
      stereoFallbackFailedTracks: 1,
    })
    expect(
      await card.findByRole('region', { name: 'Stereo fallbacks' }),
    ).toBeInTheDocument()
    expect(statValue(card, 'Titles waiting')).toBe('3')
    expect(statValue(card, 'Tracks waiting')).toBe('2')
    expect(statValue(card, 'Cannot be made')).toBe('1')
  })

  it.each([
    { stereoFallbackWaitingTracks: 2 },
    { stereoFallbackFailedTracks: 1 },
  ])('shows the stereo counts when there are no copies: %o', async (counts) => {
    const card = await renderCopies(counts)
    expect(
      await card.findByRole('region', { name: 'Stereo fallbacks' }),
    ).toBeInTheDocument()
    expect(card.queryByText('No copies yet')).not.toBeInTheDocument()
  })

  it('shows an empty state for a library with nothing to copy', async () => {
    const card = await renderCopies({})
    expect(await card.findByText('No copies yet')).toBeInTheDocument()
    expect(card.queryByText('Titles waiting')).not.toBeInTheDocument()
  })

  it('shows the error when the counts cannot load', async () => {
    const card = await renderCopies(
      new ConnectError('counts are down', Code.Internal),
    )
    expect(await card.findByText('counts are down')).toBeInTheDocument()
  })
})
