import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { ListMediaFilesResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  GetQualityPresetsResponseSchema,
  ListSourcesResponseSchema,
  QualityPreset,
  QualityPresetsSchema,
  SetQualityPresetsResponseSchema,
  type SetQualityPresetsRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

type PresetsInit = MessageInitShape<typeof QualityPresetsSchema>

const DEFAULTS: PresetsInit = {
  whenReady: QualityPreset.QUALITY_PRESET_4K,
  waitForQuality: QualityPreset.QUALITY_PRESET_1080P,
  upgrade: QualityPreset.QUALITY_PRESET_4K,
}

function renderQuality(options: { setError?: ConnectError } = {}) {
  let presets = DEFAULTS
  const calls = { set: [] as SetQualityPresetsRequest[] }
  renderPortal({
    initialPath: '/admin/cinema?tab=settings',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, {}),
    },
    sourcesHandlers: {
      listSources: () => create(ListSourcesResponseSchema, {}),
      getQualityPresets: () =>
        create(GetQualityPresetsResponseSchema, { presets }),
      setQualityPresets: (req) => {
        calls.set.push(req)
        if (options.setError) throw options.setError
        presets = req.presets!
        return create(SetQualityPresetsResponseSchema, { presets })
      },
    },
  })
  return calls
}

async function qualityCard() {
  const title = await screen.findByText('Quality', {
    selector: '[data-slot="card-title"]',
  })
  const card = title.closest<HTMLElement>('[data-slot="card"]')
  if (!card) throw new Error('Quality card not found')
  await within(card).findByLabelText('When ready')
  return within(card)
}

async function pick(select: HTMLElement, name: string) {
  fireEvent.click(select)
  const option = await screen.findByRole('option', { name })
  fireEvent.pointerDown(option)
  fireEvent.mouseDown(option)
  fireEvent.pointerUp(option)
  fireEvent.click(option)
}

describe('Cinema quality card', () => {
  it('shows the preset for each mode, with Play now read-only', async () => {
    renderQuality()
    const card = await qualityCard()

    expect(card.getByLabelText('When ready')).toHaveTextContent('4K')
    expect(card.getByLabelText('Wait for quality')).toHaveTextContent('1080p')
    expect(card.getByLabelText('Upgrades')).toHaveTextContent('4K')
    expect(card.getByLabelText('Play now')).toHaveValue('Watchable floor')
    expect(card.getByLabelText('Play now')).toHaveAttribute('readonly')
    expect(
      card.getByText('Full HD, preferring H.264 so it plays in every browser.'),
    ).toBeInTheDocument()
  })

  it('saves a new When ready preset', async () => {
    const calls = renderQuality()
    const card = await qualityCard()

    await pick(card.getByLabelText('When ready'), '720p')
    fireEvent.click(card.getByRole('button', { name: 'Save presets' }))

    await waitFor(() => expect(calls.set).toHaveLength(1))
    expect(calls.set[0]!.presets).toMatchObject({
      ...DEFAULTS,
      whenReady: QualityPreset.QUALITY_PRESET_720P,
    })
    expect(await screen.findByText('Quality presets saved.')).toBeVisible()
  })

  it('never offers Play now for another mode', async () => {
    renderQuality()
    const card = await qualityCard()

    fireEvent.click(card.getByLabelText('Upgrades'))
    await screen.findByRole('option', { name: '720p' })
    expect(
      screen.queryByRole('option', { name: 'Watchable floor' }),
    ).not.toBeInTheDocument()
  })

  it('shows a save error', async () => {
    renderQuality({
      setError: new ConnectError('nope', Code.PermissionDenied),
    })
    const card = await qualityCard()

    fireEvent.click(card.getByRole('button', { name: 'Save presets' }))

    expect(await card.findByText('nope')).toBeInTheDocument()
  })
})
