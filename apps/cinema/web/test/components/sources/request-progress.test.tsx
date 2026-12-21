import {
  RequestMode,
  ViewerStep,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { fireEvent, render, screen } from '@testing-library/react'
import { RequestProgress } from '#/components/sources/request-progress'
import { afterEach, describe, expect, it, vi } from 'vitest'

const STEP_TEXT = 'Downloading to library · Waiting for space to download'

describe('RequestProgress', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens a cut-off step in full in a popover', async () => {
    // jsdom lays nothing out, so every line reads as wider than the box.
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
    render(
      <RequestProgress
        progress={{
          mode: RequestMode.WHEN_READY,
          step: ViewerStep.WAITING_FOR_SPACE,
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: STEP_TEXT }))

    expect(await screen.findByRole('dialog')).toHaveTextContent(STEP_TEXT)
  })
})
