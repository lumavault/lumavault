import type {
  DownloadJobRow,
  RequestPriorityValue,
} from '#/data/cinema/download-job/types.js'
import type {
  cinemaRequestOrigin,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'

/** A viewer's request row in cinema.requests. */
export type RequestRow = typeof cinemaRequests.$inferSelect

/** viewer when someone asked for the title, automatic when it was queued for them. */
export type RequestOriginValue = (typeof cinemaRequestOrigin.enumValues)[number]

/** One of a viewer's requests with the job it is on, and the title's library ID once it has one. */
export interface MyRequestItem {
  request: RequestRow
  job: DownloadJobRow
  libraryId: string | null
}

/** The requests left on a job: the highest priority, null when none is left, and whether any is Play now or Wait for quality. */
export interface RemainingRequests {
  priority: RequestPriorityValue | null
  hasRelayMode: boolean
}
