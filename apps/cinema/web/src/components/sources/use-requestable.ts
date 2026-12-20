import { createQueryOptions } from '@connectrpc/connect-query'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useQuery, useTransport } from '@lumavault/ui/rpc'
import { useQueries } from '@tanstack/react-query'
import type { DiscoverKind } from '#/components/sources/discover'

export type Requestable = 'checking' | 'yes' | 'no' | 'unknown'

function toRequestable(query: {
  isError: boolean
  isPending: boolean
  data?: { requestable: boolean }
}): Requestable {
  if (query.isError) {
    return 'unknown'
  }
  if (query.isPending || !query.data) {
    return 'checking'
  }
  return query.data.requestable ? 'yes' : 'no'
}

// The check takes a single movie or episode, so a series card cannot be checked as a whole.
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
  return checkable ? toRequestable(query) : 'unknown'
}

// Checks each episode of one season, keyed by episode number. Rows and the series header ask for
// the same episodes, so each episode is checked once.
export function useEpisodesRequestable(
  tmdbSeriesId: number,
  seasonNumber: number,
  episodeNumbers: number[],
): Map<number, Requestable> {
  const transport = useTransport()
  const results = useQueries({
    queries: episodeNumbers.map((episodeNumber) =>
      createQueryOptions(
        CinemaSourcesService.method.checkRequestable,
        {
          target: {
            target: {
              case: 'episode',
              value: { tmdbSeriesId, seasonNumber, episodeNumber },
            },
          },
        },
        { transport },
      ),
    ),
  })
  return new Map(
    episodeNumbers.map((episodeNumber, index) => [
      episodeNumber,
      toRequestable(results[index]!),
    ]),
  )
}
