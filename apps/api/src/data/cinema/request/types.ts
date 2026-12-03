import type {
  cinemaRequestOrigin,
  cinemaRequests,
} from '#/db/schemas/cinema/requests.js'

/** A viewer's request row in cinema.requests. */
export type RequestRow = typeof cinemaRequests.$inferSelect

/** viewer when someone asked for the title, automatic when it was queued for them. */
export type RequestOriginValue = (typeof cinemaRequestOrigin.enumValues)[number]
