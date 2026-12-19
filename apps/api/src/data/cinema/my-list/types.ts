/** A library movie or series named by its ID. */
export type MyListTitle =
  { kind: 'movie'; id: string } | { kind: 'series'; id: string }

/** One saved title on a viewer's My List, with its row ID and save time for paging. */
export interface MyListEntry {
  id: string
  addedAt: Date
  title: MyListTitle
}
