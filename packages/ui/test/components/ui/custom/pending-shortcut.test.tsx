import { fireEvent, render, screen } from '@testing-library/react'
import { PendingShortcutIndicator } from '#components/ui/custom/pending-shortcut'
import {
  ShortcutsProvider,
  useShortcutAction,
  type ShortcutAction,
} from '#shortcuts'
import { describe, expect, it, vi } from 'vitest'

function Register(props: ShortcutAction) {
  useShortcutAction(props)
  return null
}

describe('PendingShortcutIndicator', () => {
  it('shows the first key of a sequence until the second key ends it', () => {
    const run = vi.fn()
    render(
      <ShortcutsProvider>
        <Register id="go.home" label="Go to Home" keys="g h" run={run} />
        <PendingShortcutIndicator />
      </ShortcutsProvider>,
    )

    const status = screen.getByRole('status')
    expect(status).toBeEmptyDOMElement()

    fireEvent.keyDown(window, { key: 'g' })
    expect(status).toHaveTextContent('then…')

    fireEvent.keyDown(window, { key: 'h' })
    expect(run).toHaveBeenCalledTimes(1)
    expect(status).toBeEmptyDOMElement()
  })
})
