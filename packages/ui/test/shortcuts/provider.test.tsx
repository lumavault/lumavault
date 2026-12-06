import { act, fireEvent, render, screen } from '@testing-library/react'
import {
  ShortcutsProvider,
  usePendingShortcut,
  useRunShortcutAction,
  useShortcutAction,
  useShortcutActions,
  useShortcutScope,
  type ShortcutAction,
} from '#shortcuts'
import { afterEach, describe, expect, it, vi } from 'vitest'

function Register(props: ShortcutAction) {
  useShortcutAction(props)
  return null
}

function Layer({ scope }: { scope: string | null }) {
  useShortcutScope(scope)
  return null
}

function ActionList() {
  const actions = useShortcutActions()
  return (
    <ul>
      {actions.map((action) => (
        <li key={action.id}>{action.label}</li>
      ))}
    </ul>
  )
}

function Pending() {
  const pending = usePendingShortcut()
  return <output>{pending ?? 'none'}</output>
}

afterEach(() => {
  vi.useRealTimers()
})

describe('ShortcutsProvider', () => {
  it('runs single-key shortcuts and skips them while typing in a field', () => {
    const run = vi.fn()
    render(
      <ShortcutsProvider>
        <Register id="create" label="Create" keys="c" run={run} />
        <input aria-label="Name" />
      </ShortcutsProvider>,
    )

    fireEvent.keyDown(window, { key: 'c' })
    expect(run).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'c' })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('ignores keydown events without a key, as Chrome autofill sends them', () => {
    const run = vi.fn()
    const errors: string[] = []
    const onError = (event: ErrorEvent) => {
      errors.push(event.message)
      event.preventDefault()
    }
    window.addEventListener('error', onError)
    render(
      <ShortcutsProvider>
        <Register
          id="palette"
          label="Palette"
          keys="mod+k"
          allowInInputs
          run={run}
        />
        <input aria-label="Email" />
      </ShortcutsProvider>,
    )

    screen
      .getByLabelText('Email')
      .dispatchEvent(new Event('keydown', { bubbles: true }))
    window.removeEventListener('error', onError)
    expect(errors).toEqual([])
    expect(run).not.toHaveBeenCalled()
  })

  it('runs two-key sequences and shows the pending first key', () => {
    vi.useFakeTimers()
    const goHome = vi.fn()
    render(
      <ShortcutsProvider>
        <Register id="home" label="Go home" keys="g h" run={goHome} />
        <Pending />
      </ShortcutsProvider>,
    )

    act(() => {
      fireEvent.keyDown(window, { key: 'g' })
    })
    expect(screen.getByRole('status')).toHaveTextContent('g')

    act(() => {
      fireEvent.keyDown(window, { key: 'h' })
    })
    expect(goHome).toHaveBeenCalledTimes(1)
    expect(screen.getByText('none')).toBeInTheDocument()
  })

  it('forgets a half-typed sequence after a pause', () => {
    vi.useFakeTimers()
    const goHome = vi.fn()
    render(
      <ShortcutsProvider>
        <Register id="home" label="Go home" keys="g h" run={goHome} />
        <Pending />
      </ShortcutsProvider>,
    )

    act(() => {
      fireEvent.keyDown(window, { key: 'g' })
      vi.advanceTimersByTime(2000)
    })
    act(() => {
      fireEvent.keyDown(window, { key: 'h' })
    })
    expect(goHome).not.toHaveBeenCalled()
  })

  it('lets the most recently mounted action win a shared key', () => {
    const page = vi.fn()
    const overlay = vi.fn()
    const { rerender } = render(
      <ShortcutsProvider>
        <Register id="page" label="Page search" keys="/" run={page} />
      </ShortcutsProvider>,
    )
    rerender(
      <ShortcutsProvider>
        <Register id="page" label="Page search" keys="/" run={page} />
        <Register id="overlay" label="Overlay search" keys="/" run={overlay} />
      </ShortcutsProvider>,
    )

    fireEvent.keyDown(window, { key: '/' })
    expect(overlay).toHaveBeenCalledTimes(1)
    expect(page).not.toHaveBeenCalled()
  })

  it('ignores page shortcuts inside dialogs unless the action allows it', () => {
    const create = vi.fn()
    const palette = vi.fn()
    render(
      <ShortcutsProvider>
        <Register id="create" label="Create" keys="c" run={create} />
        <Register
          id="palette"
          label="Palette"
          keys="mod+k"
          allowInDialogs
          allowInInputs
          run={palette}
        />
        <div role="dialog">
          <button type="button">Inside</button>
        </div>
      </ShortcutsProvider>,
    )
    const inside = screen.getByRole('button', { name: 'Inside' })

    fireEvent.keyDown(inside, { key: 'c' })
    expect(create).not.toHaveBeenCalled()

    fireEvent.keyDown(inside, { key: 'k', metaKey: true, ctrlKey: true })
    fireEvent.keyDown(inside, { key: 'k', ctrlKey: true })
    fireEvent.keyDown(inside, { key: 'k', metaKey: true })
    expect(palette).toHaveBeenCalledTimes(1)
  })

  it('leaves Enter to focused buttons', () => {
    const open = vi.fn()
    const click = vi.fn()
    render(
      <ShortcutsProvider>
        <Register id="open" label="Open" keys="enter" run={open} />
        <button type="button" onClick={click}>
          Save
        </button>
      </ShortcutsProvider>,
    )

    fireEvent.keyDown(screen.getByRole('button', { name: 'Save' }), {
      key: 'Enter',
    })
    expect(open).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'Enter' })
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('lists registered actions, drops them on unmount, and runs them by id', () => {
    const run = vi.fn()
    function Runner() {
      const runAction = useRunShortcutAction()
      return (
        <button type="button" onClick={() => runAction('invite')}>
          Run
        </button>
      )
    }
    const { rerender } = render(
      <ShortcutsProvider>
        <Register id="invite" label="New invite" keys="c" run={run} />
        <ActionList />
        <Runner />
      </ShortcutsProvider>,
    )

    expect(screen.getByText('New invite')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(run).toHaveBeenCalledTimes(1)

    rerender(
      <ShortcutsProvider>
        <ActionList />
        <Runner />
      </ShortcutsProvider>,
    )
    expect(screen.queryByText('New invite')).not.toBeInTheDocument()
  })

  it('calls the latest handler without re-registering', () => {
    const first = vi.fn()
    const second = vi.fn()
    function Changing({ handler }: { handler: () => void }) {
      useShortcutAction({ id: 'x', label: 'X', keys: 'x', run: handler })
      return null
    }
    const { rerender } = render(
      <ShortcutsProvider>
        <Changing handler={first} />
      </ShortcutsProvider>,
    )
    rerender(
      <ShortcutsProvider>
        <Changing handler={second} />
      </ShortcutsProvider>,
    )

    fireEvent.keyDown(window, { key: 'x' })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a provider', () => {
    const run = vi.fn()
    render(<Register id="lonely" label="Lonely" keys="l" run={run} />)
    fireEvent.keyDown(window, { key: 'l' })
    expect(run).not.toHaveBeenCalled()
  })

  it('lets only the innermost scope and dialog-safe actions respond while a layer is open', () => {
    const pageCreate = vi.fn()
    const palette = vi.fn()
    const layerNext = vi.fn()
    const { rerender } = render(
      <ShortcutsProvider>
        <Register id="page.create" label="Create" keys="c" run={pageCreate} />
        <Register
          id="palette"
          label="Palette"
          keys="mod+k"
          allowInDialogs
          run={palette}
        />
        <Register
          id="view.next"
          label="Next"
          keys="j"
          scope="view"
          run={layerNext}
        />
        <Layer scope={null} />
      </ShortcutsProvider>,
    )

    // A scoped action stays quiet until its layer opens.
    fireEvent.keyDown(window, { key: 'j' })
    expect(layerNext).not.toHaveBeenCalled()

    rerender(
      <ShortcutsProvider>
        <Register id="page.create" label="Create" keys="c" run={pageCreate} />
        <Register
          id="palette"
          label="Palette"
          keys="mod+k"
          allowInDialogs
          run={palette}
        />
        <Register
          id="view.next"
          label="Next"
          keys="j"
          scope="view"
          run={layerNext}
        />
        <Layer scope="view" />
      </ShortcutsProvider>,
    )

    fireEvent.keyDown(window, { key: 'c' })
    fireEvent.keyDown(window, { key: 'j' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(pageCreate).not.toHaveBeenCalled()
    expect(layerNext).toHaveBeenCalledTimes(1)
    expect(palette).toHaveBeenCalledTimes(1)
  })

  it('swallows a plain key that does not finish a pending sequence', () => {
    const goHome = vi.fn()
    const openSecond = vi.fn()
    render(
      <ShortcutsProvider>
        <Register id="home" label="Go home" keys="g h" run={goHome} />
        <Register id="second" label="Open second" keys="2" run={openSecond} />
      </ShortcutsProvider>,
    )

    fireEvent.keyDown(window, { key: 'g' })
    fireEvent.keyDown(window, { key: '2' })
    expect(openSecond).not.toHaveBeenCalled()
    expect(goHome).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: '2' })
    expect(openSecond).toHaveBeenCalledTimes(1)
  })
})
