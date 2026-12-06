import { fireEvent, render, screen } from '@testing-library/react'
import { ShortcutButton } from '#components/ui/custom/shortcut-button'
import { ShortcutsProvider } from '#shortcuts'
import { describe, expect, it, vi } from 'vitest'

function renderButton(disabled = false) {
  const onClick = vi.fn()
  render(
    <ShortcutsProvider>
      <ShortcutButton
        shortcut={{ id: 'invites.create', label: 'New invite', keys: 'c' }}
        disabled={disabled}
        onClick={onClick}
      >
        New invite
      </ShortcutButton>
    </ShortcutsProvider>,
  )
  return onClick
}

describe('ShortcutButton', () => {
  it('keeps its plain name, announces the key and runs from the key', () => {
    const onClick = renderButton()
    const button = screen.getByRole('button', { name: 'New invite' })
    expect(button).toHaveAttribute('aria-keyshortcuts', 'C')

    fireEvent.keyDown(window, { key: 'c' })
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('ignores the key while disabled', () => {
    const onClick = renderButton(true)
    fireEvent.keyDown(window, { key: 'c' })
    expect(onClick).not.toHaveBeenCalled()
  })
})
