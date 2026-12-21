import { fireEvent, render, screen } from '@testing-library/react'
import { TruncatedText } from '#components/ui/custom/truncated-text'
import { afterEach, describe, expect, it, vi } from 'vitest'

const TEXT = 'Downloading to library · Waiting for space to download'

// jsdom lays nothing out, so each test says whether the text overflows its line.
function overflow(cutOff: boolean) {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(
    cutOff ? 400 : 100,
  )
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
}

describe('TruncatedText', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('stays plain text when it fits', () => {
    overflow(false)
    render(<TruncatedText>{TEXT}</TruncatedText>)

    expect(screen.getByText(TEXT).tagName).toBe('SPAN')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('opens the whole text in a popover when it is cut off', async () => {
    overflow(true)
    render(<TruncatedText>{TEXT}</TruncatedText>)

    fireEvent.click(screen.getByRole('button', { name: TEXT }))

    expect(await screen.findByRole('dialog')).toHaveTextContent(TEXT)
  })

  it('keeps an open popover when new text fits the line', async () => {
    overflow(true)
    const { rerender } = render(<TruncatedText>{TEXT}</TruncatedText>)
    fireEvent.click(screen.getByRole('button', { name: TEXT }))
    await screen.findByRole('dialog')

    vi.restoreAllMocks()
    overflow(false)
    rerender(<TruncatedText>Short</TruncatedText>)

    expect(screen.getByRole('dialog')).toHaveTextContent('Short')
  })
})
