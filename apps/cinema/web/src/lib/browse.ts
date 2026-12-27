import {
  CatalogKind,
  CrewRole,
  TitleSort,
  type PersonCredit,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

export type BrowseType = 'movies' | 'series'
export type BrowseSort = 'added' | 'title' | 'year' | 'score'

// Every field is left out of the URL when it holds its default: all types, any genre, recently added.
export interface BrowseSearch {
  type?: BrowseType
  genre?: string
  // Library person ID. The list response names the person for the chip.
  person?: string
  sort?: BrowseSort
}

export const BROWSE_PAGE_SIZE = 30

/** The title list kind each type filter asks for. Without a type filter the list holds both. */
export const BROWSE_KINDS: Record<BrowseType, CatalogKind> = {
  movies: CatalogKind.MOVIE,
  series: CatalogKind.SERIES,
}

export const BROWSE_SORTS: Record<BrowseSort, TitleSort> = {
  added: TitleSort.RECENTLY_ADDED,
  title: TitleSort.TITLE,
  year: TitleSort.YEAR,
  score: TitleSort.SCORE,
}

export const DEFAULT_BROWSE_SORT: BrowseSort = 'added'

export const BROWSE_SORT_LABELS: Record<BrowseSort, string> = {
  added: 'Recently added',
  title: 'Title',
  year: 'Year',
  score: 'Score',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The list call rejects a person ID that is not a UUID. */
export function isPersonId(value: string): boolean {
  return UUID.test(value)
}

export function parseBrowseSearch(
  search: Record<string, unknown>,
): BrowseSearch {
  const genre = typeof search.genre === 'string' ? search.genre.trim() : ''
  // A mistyped person ID in a link is dropped here.
  const person =
    typeof search.person === 'string' && isPersonId(search.person)
      ? search.person
      : ''
  const type =
    search.type === 'movies' || search.type === 'series'
      ? search.type
      : undefined
  const sort =
    search.sort === 'title' || search.sort === 'year' || search.sort === 'score'
      ? search.sort
      : undefined
  return {
    ...(type ? { type } : {}),
    ...(genre ? { genre } : {}),
    ...(person ? { person } : {}),
    ...(sort ? { sort } : {}),
  }
}

const CREW_ROLE_LABELS: Partial<Record<CrewRole, string>> = {
  [CrewRole.DIRECTOR]: 'Director',
  [CrewRole.CREATOR]: 'Creator',
}

/**
 * What a person did on a title, such as "as Ripley · Director". A cast credit with no
 * character name reads Actor. Empty when there is nothing to say.
 */
export function personRoleLabel(credit: PersonCredit | undefined): string {
  if (!credit) {
    return ''
  }
  const cast = credit.cast
    ? credit.character
      ? [`as ${credit.character}`]
      : ['Actor']
    : []
  const crew = credit.crewRoles.flatMap((role) => CREW_ROLE_LABELS[role] ?? [])
  return [...cast, ...crew].join(' · ')
}
