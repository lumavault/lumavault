import {
  RequestMode,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, render, screen } from '@testing-library/react'
import { RequestProgress } from '#/components/sources/request-progress'
import { afterEach, describe, expect, it, vi } from 'vitest'

const PROGRESS = {
  mode: RequestMode.WHEN_READY,
  step: ViewerStep.WAITING_FOR_SPACE,
  audioLanguage: 'en',
}

// jsdom lays nothing out, so each test says whether text overflows its line.
function overflow(cutOff: boolean) {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(
    cutOff ? 400 : 100,
  )
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
}

describe('RequestProgress', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('offers no expand button when every line fits', () => {
    overflow(false)
    render(<RequestProgress progress={PROGRESS} />)

    expect(
      screen.queryByRole('button', { name: 'Show all download status' }),
    ).toBeNull()
  })

  it('expands cut-off text so every line wraps, and collapses it again', () => {
    overflow(true)
    render(<RequestProgress progress={PROGRESS} />)
    const text = screen.getByText(
      'Downloading to library · Waiting for space to download',
    )
    expect(text).toHaveClass('truncate')

    fireEvent.click(
      screen.getByRole('button', { name: 'Show all download status' }),
    )
    expect(text).not.toHaveClass('truncate')
    expect(
      screen.getByRole('button', { name: 'Show less download status' }),
    ).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(
      screen.getByRole('button', { name: 'Show less download status' }),
    )
    expect(text).toHaveClass('truncate')
  })
})
