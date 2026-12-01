import type { GetHomeResponse } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

export function isEmptyHome(home: GetHomeResponse): boolean {
  return (
    home.heroes.length === 0 &&
    home.continueWatching.length === 0 &&
    home.recentlyAdded.length === 0 &&
    home.movies.length === 0 &&
    home.series.length === 0
  )
}
