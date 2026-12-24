import type { WantedTitle } from '#/lib/addons/title-match.js'

/** A movie to check release names against. */
export function movie(title: string, year: number | null = null): WantedTitle {
  return { kind: 'movie', title, year }
}

/** A show to check release names against. */
export function show(title: string): WantedTitle {
  return { kind: 'series', title }
}
