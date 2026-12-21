import type {
  DownloadJobRow,
  RequestPriorityValue,
} from '#/data/cinema/download-job/types.js'
import type { cinemaRequests } from '#/db/schemas/cinema/requests.js'

/** A viewer's request row in cinema.requests. */
export type RequestRow = typeof cinemaRequests.$inferSelect

/**
 * One of a viewer's requests with the job it is on, the title's library ID once it has one, and
 * whether the viewer has finished watching it. Only an episode in the library can be finished.
 */
export interface MyRequestItem {
  request: RequestRow
  job: DownloadJobRow
  libraryId: string | null
  finished: boolean
}

/** The requests left on a job: the highest priority, null when none is left, and whether any is Play now or Wait for quality. */
export interface RemainingRequests {
  priority: RequestPriorityValue | null
  hasRelayMode: boolean
}
