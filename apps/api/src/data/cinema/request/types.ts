import type { cinemaRequests } from '#/db/schemas/cinema/requests.js'

/** A viewer's request row in cinema.requests. */
export type RequestRow = typeof cinemaRequests.$inferSelect
