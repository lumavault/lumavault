import type { DbOrTx } from '#/db/index.js'
import { cinemaRequests } from '#/db/schemas/cinema/requests.js'
import { and, eq } from 'drizzle-orm'

/** Deletes one of the viewer's requests. Returns false when it was already gone. */
export async function deleteMyRequest(
  db: DbOrTx,
  userId: string,
  requestId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(cinemaRequests)
    .where(
      and(eq(cinemaRequests.id, requestId), eq(cinemaRequests.userId, userId)),
    )
    .returning({ id: cinemaRequests.id })
  return deleted.length > 0
}
