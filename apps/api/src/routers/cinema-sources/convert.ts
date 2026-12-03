// Conversions and shared errors between CinemaSourcesService wire types and the API's own values.
// Shared by the Cinema Sources router files; it registers no RPCs itself.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  RequestStatus,
  SourceTransport,
  type RequestTarget,
  type SourceCandidateSchema,
  type SourceSchema,
  type SourceTarget,
  type SourceTargetSchema,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type {
  DownloadJobStatusValue,
  DownloadTarget,
} from '#/data/cinema/download-job/types.js'
import type { SourceRow } from '#/data/cinema/source/types.js'
import {
  AddonError,
  type AddonCandidate,
  type AddonErrorReason,
} from '#/lib/addons/index.js'
import {
  nonNegativeIntSchema,
  parseInput,
  positiveIntSchema,
} from '#/lib/validation.js'
import {
  matchTargetFromWire,
  type CatalogMatchTarget,
} from '#/routers/cinema/convert.js'
import { RESOLUTION_HEIGHTS } from '#/services/cinema-sources/index.js'
import { z } from 'zod'

// A link the add-on refuses or cannot serve needs fixing; a slow or down add-on may recover.
const ADDON_ERROR_CODES: Record<AddonErrorReason, Code> = {
  blocked: Code.InvalidArgument,
  invalid: Code.InvalidArgument,
  too_large: Code.InvalidArgument,
  timeout: Code.Unavailable,
  unavailable: Code.Unavailable,
}

/** A source row as a CinemaSourcesService Source message. */
export function sourceToWire(
  row: SourceRow,
): MessageInitShape<typeof SourceSchema> {
  return {
    id: row.id,
    manifestUrl: row.manifestUrl,
    name: row.name,
    enabled: row.enabled,
    lastCheckedAt: row.lastCheckedAt
      ? timestampFromDate(row.lastCheckedAt)
      : undefined,
    lastError: row.lastError ?? '',
    createdAt: timestampFromDate(row.createdAt),
  }
}

/** AlreadyExists error for a manifest link that is already registered. */
export function sourceExistsError(): ConnectError {
  return new ConnectError('source is already added', Code.AlreadyExists)
}

/** Runs an add-on call and converts any AddonError into a ConnectError with its reason. */
export async function withAddonErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof AddonError) {
      throw new ConnectError(err.message, ADDON_ERROR_CODES[err.reason])
    }
    throw err
  }
}

/** Validates a SourceTarget into a movie or episode catalog target. */
export function sourceTargetFromWire(
  target: SourceTarget | undefined,
): CatalogMatchTarget {
  return matchTargetFromWire(target?.target ?? { case: undefined })
}

/** One add-on stream as a SourceCandidate message, for Super-Admins only. */
export function candidateToWire(
  source: SourceRow,
  candidate: AddonCandidate,
): MessageInitShape<typeof SourceCandidateSchema> {
  return {
    sourceId: source.id,
    sourceName: source.name,
    streamTitle: candidate.label,
    transport:
      candidate.source.kind === 'url'
        ? SourceTransport.HTTPS
        : SourceTransport.BITTORRENT,
    resolutionHeight: candidate.resolution
      ? RESOLUTION_HEIGHTS[candidate.resolution]
      : undefined,
    sizeBytes:
      candidate.sizeBytes === null ? undefined : BigInt(candidate.sizeBytes),
    seeders: candidate.seeders ?? undefined,
  }
}

/** What a viewer may request: a movie, an episode, or a whole season. */
export type RequestTargetValue =
  | DownloadTarget
  | { kind: 'season'; tmdbSeriesId: number; seasonNumber: number }

const requestTargetSchema = z.discriminatedUnion(
  'case',
  [
    z.object({
      case: z.literal('tmdbMovieId'),
      value: positiveIntSchema('tmdb_movie_id'),
    }),
    z.object({
      case: z.literal('episode'),
      value: z.object({
        tmdbSeriesId: positiveIntSchema('tmdb_series_id'),
        seasonNumber: nonNegativeIntSchema('season_number'),
        episodeNumber: positiveIntSchema('episode_number'),
      }),
    }),
    z.object({
      case: z.literal('season'),
      value: z.object({
        tmdbSeriesId: positiveIntSchema('tmdb_series_id'),
        seasonNumber: nonNegativeIntSchema('season_number'),
      }),
    }),
  ],
  { error: 'target tmdb_movie_id, episode, or season is required' },
)

/** Validates a RequestTarget into a movie, episode, or season. */
export function requestTargetFromWire(
  target: RequestTarget | undefined,
): RequestTargetValue {
  const parsed = parseInput(
    requestTargetSchema,
    target?.target ?? { case: undefined },
  )
  switch (parsed.case) {
    case 'tmdbMovieId':
      return { kind: 'movie', tmdbMovieId: parsed.value }
    case 'episode':
      return { kind: 'episode', ...parsed.value }
    case 'season':
      return { kind: 'season', ...parsed.value }
  }
}

/** A movie or episode as a SourceTarget message. */
export function downloadTargetToWire(
  target: DownloadTarget,
): MessageInitShape<typeof SourceTargetSchema> {
  return target.kind === 'movie'
    ? { target: { case: 'tmdbMovieId', value: target.tmdbMovieId } }
    : {
        target: {
          case: 'episode',
          value: {
            tmdbSeriesId: target.tmdbSeriesId,
            seasonNumber: target.seasonNumber,
            episodeNumber: target.episodeNumber,
          },
        },
      }
}

/**
 * The neutral status a viewer sees for a title, from whether it is playable and its newest
 * job. A ready job whose file is gone counts as not requested, so the title can be asked again.
 */
export function requestStatusToWire(
  inLibrary: boolean,
  jobStatus: DownloadJobStatusValue | undefined,
): RequestStatus {
  if (inLibrary) {
    return RequestStatus.READY
  }
  switch (jobStatus) {
    case 'queued':
      return RequestStatus.REQUESTED
    case 'downloading':
      return RequestStatus.PREPARING
    case 'unavailable':
    case 'cancelled':
      return RequestStatus.UNAVAILABLE
    default:
      return RequestStatus.NOT_REQUESTED
  }
}

/** AlreadyExists error for a request whose title is already playable in the library. */
export function titleInLibraryError(): ConnectError {
  return new ConnectError('title is already in the library', Code.AlreadyExists)
}
