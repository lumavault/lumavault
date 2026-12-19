/** A saved movie or series named by kind and TMDB ID, in the library or not. */
export interface MyListTitle {
  kind: 'movie' | 'series'
  tmdbId: number
}

/** One saved title on a viewer's My List, with its row ID and save time for paging. */
export interface MyListEntry {
  id: string
  addedAt: Date
  title: MyListTitle
}
