import { createQueryOptions } from '@connectrpc/connect-query'
import type { Episode } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useQuery, useTransport } from '@lumavault/ui/rpc'
import { useQueries } from '@tanstack/react-query'
import { isAfterToday } from '#/lib/format'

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
  kind: 'movie' | 'series',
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
// the same episodes, so each episode is checked once. An episode that has not aired can be
// requested without a check, since the sources have nothing for it yet.
export function useEpisodesRequestable(
  tmdbSeriesId: number,
  seasonNumber: number,
  episodes: Pick<Episode, 'episodeNumber' | 'airDate'>[],
): Map<number, Requestable> {
  const transport = useTransport()
  const results = useQueries({
    queries: episodes.map(({ episodeNumber, airDate }) => ({
      ...createQueryOptions(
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
      enabled: !isAfterToday(airDate),
    })),
  })
  return new Map(
    episodes.map(({ episodeNumber, airDate }, index) => [
      episodeNumber,
      isAfterToday(airDate) ? 'yes' : toRequestable(results[index]!),
    ]),
  )
}
