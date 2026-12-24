import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect } from 'vitest'

export function findAudioDialog() {
  return screen.findByRole('dialog', { name: 'Choose the main audio' })
}

export function findChangeAudioDialog() {
  return screen.findByRole('dialog', { name: 'Change the main audio' })
}

export function mainAudioSelect(dialog: HTMLElement) {
  return within(dialog).getByRole('combobox', { name: 'Main audio' })
}

export async function pickMainAudio(dialog: HTMLElement, language: string) {
  fireEvent.click(mainAudioSelect(dialog))
  const option = await screen.findByRole('option', { name: language })
  // Base UI selects an option on the full pointer sequence, not on click alone.
  fireEvent.pointerDown(option)
  fireEvent.mouseDown(option)
  fireEvent.pointerUp(option)
  fireEvent.click(option)
}

async function answerDialog(
  dialog: HTMLElement,
  language: string,
  buttonName: string,
) {
  await pickMainAudio(dialog, language)
  const button = within(dialog).getByRole('button', { name: buttonName })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

// Answers the main audio dialog that a title's first request opens, then sends the request.
export async function confirmAudio(language = 'English') {
  await answerDialog(await findAudioDialog(), language, 'Request')
}

// Opens Change on the page's audio line, picks a language and saves it.
export async function changeAudio(language: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Change audio' }))
  await answerDialog(await findChangeAudioDialog(), language, 'Save')
}
