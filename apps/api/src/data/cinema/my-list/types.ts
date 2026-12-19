/** A saved movie or series named by kind and TMDB ID, in the library or not. */
export interface MyListTitle {
  kind: 'movie' | 'series'
  tmdbId: number
}

/** A saved title with its library movie or series ID, or null when it is not in the library. */
export interface MyListSave extends MyListTitle {
  libraryId: string | null
}

/** One saved title on a viewer's My List, with its row ID and save time for paging. */
export interface MyListEntry {
  id: string
  addedAt: Date
  title: MyListTitle
}
