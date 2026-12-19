// How long a title's stored TMDB details are kept before the details worker fetches them again.
export const DETAILS_REFRESH_AGE_MS = 30 * 24 * 60 * 60 * 1000

// Title list sort values for a title with no year or no score. Stored years are positive and
// scores run 0 to 10, so these sort below every stored value, which puts such titles last.
export const MISSING_YEAR_SORT = 0
export const MISSING_SCORE_SORT = -1
