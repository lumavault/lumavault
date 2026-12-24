import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect } from 'vitest'

export function findAudioDialog() {
  return screen.findByRole('dialog', { name: 'Choose the main audio' })
}

export function mainAudioSelect(dialog: HTMLElement) {
  return within(dialog).getByRole('combobox', { name: 'Main audio' })
}

// Answers the main audio dialog that a title's first request opens, then sends the request.
export async function confirmAudio(language = 'English') {
  const dialog = await findAudioDialog()
  fireEvent.click(mainAudioSelect(dialog))
  const option = await screen.findByRole('option', { name: language })
  // Base UI selects an option on the full pointer sequence, not on click alone.
  fireEvent.pointerDown(option)
  fireEvent.mouseDown(option)
  fireEvent.pointerUp(option)
  fireEvent.click(option)
  const request = within(dialog).getByRole('button', { name: 'Request' })
  await waitFor(() => expect(request).toBeEnabled())
  fireEvent.click(request)
}
