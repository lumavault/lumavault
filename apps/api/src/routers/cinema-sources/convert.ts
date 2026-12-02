// Conversions and shared errors between CinemaSourcesService wire types and the API's own values.
// Shared by the Cinema Sources router files; it registers no RPCs itself.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import type { SourceSchema } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import type { SourceRow } from '#/data/cinema/source/types.js'
import { AddonError, type AddonErrorReason } from '#/lib/addons/index.js'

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
