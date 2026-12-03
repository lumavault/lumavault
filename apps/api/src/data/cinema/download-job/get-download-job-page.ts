import { keysetBeforeTz, keysetOrderDesc, type PageCursor } from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'

import type { DownloadJobRow } from './types.js'

/** One page of jobs, newest first, starting after the cursor. */
export async function getDownloadJobPage(
  db: DbOrTx,
  page: { after?: PageCursor; limit: number },
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return db
    .select()
    .from(t)
    .where(
      page.after ? keysetBeforeTz(t.createdAt, t.id, page.after) : undefined,
    )
    .orderBy(...keysetOrderDesc(t.createdAt, t.id))
    .limit(page.limit)
    .catch(noRowsOnBadUuid)
}
