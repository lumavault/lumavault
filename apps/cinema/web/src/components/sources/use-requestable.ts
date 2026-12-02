import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useQuery } from '@lumavault/ui/rpc'
import type { DiscoverKind } from '#/components/sources/discover'

export type Requestable = 'checking' | 'yes' | 'no' | 'unknown'

// Only movies can be checked for now: viewers cannot list a series' episodes yet, and the
// check takes a single movie or episode.
export function useRequestable(
  kind: DiscoverKind,
  tmdbId: number,
  enabled = true,
): Requestable {
  const checkable = enabled && kind === 'movie'
  const query = useQuery(
    CinemaSourcesService.method.checkRequestable,
    { target: { target: { case: 'tmdbMovieId', value: tmdbId } } },
    { enabled: checkable },
  )
  if (!checkable || query.isError) {
    return 'unknown'
  }
  if (query.isPending) {
    return 'checking'
  }
  return query.data.requestable ? 'yes' : 'no'
}
