import type { MessageInitShape } from '@bufbuild/protobuf'
import type {
  cinemaDownloadJobEventKind,
  cinemaDownloadJobEvents,
} from '#/db/schemas/cinema/requests.js'

import type { DOWNLOAD_JOB_EVENT_SCHEMAS } from './constants.js'

export type DownloadJobEventKindValue =
  (typeof cinemaDownloadJobEventKind.enumValues)[number]

/** A row in cinema.download_job_events. */
export type DownloadJobEventRow = typeof cinemaDownloadJobEvents.$inferSelect

/** One event to add, with details typed by its kind's proto message. */
export type NewDownloadJobEvent = {
  [K in DownloadJobEventKindValue]: {
    jobId: string
    kind: K
    details: MessageInitShape<(typeof DOWNLOAD_JOB_EVENT_SCHEMAS)[K]>
    /** The viewer or Super-Admin the event is about, when there is one. */
    userId?: string
  }
}[DownloadJobEventKindValue]

/** An event with the name of the account it is about, null when there is none. */
export interface DownloadJobEventItem {
  event: DownloadJobEventRow
  user: { name: string } | null
}
