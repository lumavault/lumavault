import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { ListMediaFilesResponseSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  AddSourceResponseSchema,
  ListSourcesResponseSchema,
  RemoveSourceResponseSchema,
  SetSourceEnabledResponseSchema,
  SourceSchema,
  type AddSourceRequest,
  type RemoveSourceRequest,
  type SetSourceEnabledRequest,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderPortal } from '#test/support/render-portal'
import { superAdminViewer } from '#test/support/viewers'
import { describe, expect, it } from 'vitest'

const REJECTED_LINK = 'https://bad.example.com/manifest.json'

function renderSources() {
  let sources: MessageInitShape<typeof SourceSchema>[] = [
    {
      id: 'src-alpha',
      name: 'Alpha',
      manifestUrl: 'https://alpha.example.com/manifest.json',
      enabled: true,
    },
    {
      id: 'src-beta',
      name: 'Beta',
      manifestUrl: 'https://beta.example.com/manifest.json',
      enabled: false,
      lastError: 'manifest fetch timed out',
    },
  ]
  const calls = {
    add: [] as AddSourceRequest[],
    setEnabled: [] as SetSourceEnabledRequest[],
    remove: [] as RemoveSourceRequest[],
  }
  renderPortal({
    initialPath: '/admin/cinema?tab=settings',
    iamHandlers: { getViewer: () => superAdminViewer() },
    cinemaHandlers: {
      listMediaFiles: () => create(ListMediaFilesResponseSchema, {}),
    },
    sourcesHandlers: {
      listSources: () => create(ListSourcesResponseSchema, { sources }),
      addSource: (req) => {
        calls.add.push(req)
        if (req.manifestUrl === REJECTED_LINK) {
          throw new ConnectError(
            'manifest has no stream resource',
            Code.InvalidArgument,
          )
        }
        const source = {
          id: 'src-gamma',
          name: 'Gamma',
          manifestUrl: req.manifestUrl,
          enabled: true,
        }
        sources = [...sources, source]
        return create(AddSourceResponseSchema, { source })
      },
      setSourceEnabled: (req) => {
        calls.setEnabled.push(req)
        sources = sources.map((source) =>
          source.id === req.sourceId
            ? { ...source, enabled: req.enabled }
            : source,
        )
        return create(SetSourceEnabledResponseSchema, {
          source: sources.find((source) => source.id === req.sourceId),
        })
      },
      removeSource: (req) => {
        calls.remove.push(req)
        sources = sources.filter((source) => source.id !== req.sourceId)
        return create(RemoveSourceResponseSchema, {})
      },
    },
  })
  return calls
}

function sourceRow(name: string) {
  return screen.getByRole('row', { name: new RegExp(`^${name}`) })
}

async function openAddDialog(link: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Add source' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add a source' })
  fireEvent.change(within(dialog).getByLabelText('Manifest link'), {
    target: { value: link },
  })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add source' }))
  return dialog
}

describe('Cinema sources card', () => {
  it('lists each source with its link, status, and last error', async () => {
    renderSources()

    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    const alpha = sourceRow('Alpha')
    expect(
      within(alpha).getByText('https://alpha.example.com/manifest.json'),
    ).toBeInTheDocument()
    expect(within(alpha).getByText('Enabled')).toBeInTheDocument()
    expect(within(alpha).getByText('—')).toBeInTheDocument()

    const beta = sourceRow('Beta')
    expect(within(beta).getByText('Disabled')).toBeInTheDocument()
    expect(
      within(beta).getByText('manifest fetch timed out'),
    ).toBeInTheDocument()
  })

  it('opens the add source dialog with the C key', async () => {
    renderSources()
    await screen.findByText('Alpha')
    expect(screen.getByRole('button', { name: 'Add source' })).toHaveAttribute(
      'aria-keyshortcuts',
      'C',
    )
    expect(
      screen.queryByRole('dialog', { name: 'Add a source' }),
    ).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'c' })

    expect(
      await screen.findByRole('dialog', { name: 'Add a source' }),
    ).toBeInTheDocument()
  })

  it('opens the sources table in a full view with filters', async () => {
    renderSources()
    await screen.findByText('Alpha')

    fireEvent.click(screen.getByRole('button', { name: 'Maximize Sources' }))

    const view = await screen.findByRole('dialog', { name: 'Sources' })
    expect(
      within(view).getByRole('row', { name: /^Alpha/ }),
    ).toBeInTheDocument()
    expect(within(view).getByRole('row', { name: /^Beta/ })).toBeInTheDocument()
  })

  it('adds a source from its manifest link and shows the saved name', async () => {
    const calls = renderSources()
    await screen.findByText('Alpha')

    await openAddDialog(' https://gamma.example.com/manifest.json ')

    expect(await screen.findByText('Added Gamma.')).toBeInTheDocument()
    expect(calls.add[0]?.manifestUrl).toBe(
      'https://gamma.example.com/manifest.json',
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    expect(await screen.findByText('Gamma')).toBeInTheDocument()
  })

  it('keeps the dialog open with the reason when a source is rejected', async () => {
    const calls = renderSources()
    await screen.findByText('Alpha')

    const dialog = await openAddDialog(REJECTED_LINK)

    expect(
      await within(dialog).findByText('manifest has no stream resource'),
    ).toBeInTheDocument()
    expect(calls.add).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Add a source' })).toBeVisible()
  })

  it('does not call the server for a link that is not a URL', async () => {
    const calls = renderSources()
    await screen.findByText('Alpha')

    const dialog = await openAddDialog('not a link')

    expect(
      await within(dialog).findByText(
        'Enter the full manifest link, starting with https://.',
      ),
    ).toBeInTheDocument()
    expect(calls.add).toHaveLength(0)
  })

  it('turns a source on and off', async () => {
    const calls = renderSources()
    await screen.findByText('Beta')

    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable Beta' }))

    await waitFor(() =>
      expect(
        within(sourceRow('Beta')).getByText('Enabled'),
      ).toBeInTheDocument(),
    )
    expect(calls.setEnabled[0]).toMatchObject({
      sourceId: 'src-beta',
      enabled: true,
    })

    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable Alpha' }))
    await waitFor(() =>
      expect(
        within(sourceRow('Alpha')).getByText('Disabled'),
      ).toBeInTheDocument(),
    )
    expect(calls.setEnabled[1]).toMatchObject({
      sourceId: 'src-alpha',
      enabled: false,
    })
  })

  it('removes a source only after confirming', async () => {
    const calls = renderSources()
    await screen.findByText('Alpha')

    fireEvent.click(screen.getByRole('button', { name: 'Remove Alpha' }))
    let dialog = await screen.findByRole('alertdialog', {
      name: 'Remove Alpha?',
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
    )
    expect(calls.remove).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Remove Alpha' }))
    dialog = await screen.findByRole('alertdialog', { name: 'Remove Alpha?' })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Remove source' }),
    )

    expect(await screen.findByText('Removed Alpha.')).toBeInTheDocument()
    expect(calls.remove[0]?.sourceId).toBe('src-alpha')
    await waitFor(() =>
      expect(screen.queryByText('Alpha')).not.toBeInTheDocument(),
    )
    expect(screen.getByText('Beta')).toBeInTheDocument()
  })
})
