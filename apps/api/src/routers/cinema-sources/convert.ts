// Conversions and shared errors between CinemaSourcesService wire types and the API's own values.
// Shared by the Cinema Sources router files; it registers no RPCs itself.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import {
  SourceTransport,
  type SourceCandidateSchema,
  type SourceSchema,
  type SourceTarget,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { SourceRow } from '#/data/cinema/source/types.js'
import {
  AddonError,
  type AddonCandidate,
  type AddonErrorReason,
} from '#/lib/addons/index.js'
import {
  matchTargetFromWire,
  type CatalogMatchTarget,
} from '#/routers/cinema/convert.js'

import { RESOLUTION_HEIGHTS } from './constants.js'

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
