import { fireEvent, screen, within } from '@testing-library/react'

async function pick(select: HTMLElement, name: string) {
  fireEvent.click(select)
  const option = await screen.findByRole('option', { name })
  fireEvent.pointerDown(option)
  fireEvent.mouseDown(option)
  fireEvent.pointerUp(option)
  fireEvent.click(option)
}

// Answers the audio language dialog a request button opens, keeping the original language
// unless the test picks another, then sends the request.
export async function confirmAudio(
  choice: { language?: string; whenMissing?: string } = {},
) {
  const dialog = await screen.findByRole('dialog', {
    name: 'Request in which language?',
  })
  if (choice.language) {
    await pick(
      within(dialog).getByRole('combobox', { name: 'Audio language' }),
      choice.language,
    )
  }
  if (choice.whenMissing) {
    await pick(
      within(dialog).getByRole('combobox', { name: 'If not found' }),
      choice.whenMissing,
    )
  }
  fireEvent.click(within(dialog).getByRole('button', { name: 'Request' }))
}
