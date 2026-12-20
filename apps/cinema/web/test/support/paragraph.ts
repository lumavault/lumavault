import { screen } from '@testing-library/react'

// Finds a paragraph by its whole text, even when part of it is a link.
export function getParagraph(text: string) {
  return screen.getByText(
    (_, element) => element?.tagName === 'P' && element.textContent === text,
  )
}
