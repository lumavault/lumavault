import { create, toJson, type JsonObject } from '@bufbuild/protobuf'
import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobEvents } from '#/db/schemas/cinema/requests.js'

import { DOWNLOAD_JOB_EVENT_SCHEMAS } from './constants.js'
import type { NewDownloadJobEvent } from './types.js'

/** Appends events to their jobs' logs. Pass the transaction that makes the change they record. */
export async function createDownloadJobEvents(
  db: DbOrTx,
  events: NewDownloadJobEvent[],
): Promise<void> {
  if (events.length === 0) {
    return
  }
  await db.insert(cinemaDownloadJobEvents).values(
    events.map((e) => ({
      jobId: e.jobId,
      kind: e.kind,
      details: detailsToJson(e),
      userId: e.userId ?? null,
    })),
  )
}

function detailsToJson(e: NewDownloadJobEvent): JsonObject {
  const schema = DOWNLOAD_JOB_EVENT_SCHEMAS[e.kind]
  return toJson(schema, create(schema, e.details)) as JsonObject
}
