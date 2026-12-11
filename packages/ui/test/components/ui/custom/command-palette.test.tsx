import { act, fireEvent, render, screen } from '@testing-library/react'
import { CommandPalette } from '#components/ui/custom/command-palette'
import { ShortcutsDialog } from '#components/ui/custom/shortcuts-dialog'
import { ShortcutRegistration, ShortcutsProvider } from '#shortcuts'
import { describe, expect, it, vi } from 'vitest'

function setup(run = vi.fn()) {
  render(
    <ShortcutsProvider>
      <ShortcutRegistration
        id="invite.create"
        label="New household invite"
        group="Actions"
        keys="c"
        run={run}
      />
      <ShortcutRegistration
        id="nav.users"
        label="Go to Users"
        group="Navigation"
        keys="g u"
        run={vi.fn()}
      />
      <ShortcutRegistration
        id="hidden"
        label="Secret row key"
        keys="j"
        hidden
        run={vi.fn()}
      />
      <CommandPalette groupOrder={['Actions', 'Navigation']} />
      <ShortcutsDialog groupOrder={['Actions', 'Navigation']} />
    </ShortcutsProvider>,
  )
  return run
}

describe('CommandPalette', () => {
  it('renders nothing until opened, then lists visible actions by group', async () => {
    setup()
    expect(screen.queryByText('New household invite')).not.toBeInTheDocument()

    act(() => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    })

    expect(await screen.findByText('New household invite')).toBeInTheDocument()
    expect(screen.getByText('Go to Users')).toBeInTheDocument()
    expect(screen.getByText('Actions')).toBeInTheDocument()
    expect(screen.queryByText('Secret row key')).not.toBeInTheDocument()
  })

  it('keeps its title inside the dialog, so nothing renders while closed', async () => {
    setup()
    expect(screen.queryByText('Command palette')).not.toBeInTheDocument()

    act(() => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    })
    expect(
      await screen.findByRole('dialog', { name: 'Command palette' }),
    ).toBeInTheDocument()
  })

  it('drops a chosen action when the palette reopens before it finished closing', async () => {
    const run = setup()
    act(() => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    })
    const item = await screen.findByText('New household invite')
    act(() => {
      fireEvent.click(item)
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    })
    expect(await screen.findByText('New household invite')).toBeInTheDocument()

    act(() => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    })
    await vi.waitFor(() =>
      expect(screen.queryByText('Go to Users')).not.toBeInTheDocument(),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(run).not.toHaveBeenCalled()
  })

  it('runs the chosen action once the palette has closed', async () => {
    const run = setup()
    act(() => {
      fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    })
    fireEvent.click(await screen.findByText('New household invite'))

    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('Go to Users')).not.toBeInTheDocument()
  })
})

describe('ShortcutsDialog', () => {
  it('opens with the question mark key and lists every shortcut, hidden ones included', async () => {
    setup()
    act(() => {
      fireEvent.keyDown(window, { key: '?', shiftKey: true })
    })

    expect(
      await screen.findByRole('heading', { name: 'Keyboard shortcuts' }),
    ).toBeInTheDocument()
    expect(screen.getByText('New household invite')).toBeInTheDocument()
    expect(screen.getByText('Secret row key')).toBeInTheDocument()
    expect(screen.getByText('G then U')).toBeInTheDocument()
  })
})
