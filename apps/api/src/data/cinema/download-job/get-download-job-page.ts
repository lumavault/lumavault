import {
  keysetBeforeTz,
  keysetOrderDesc,
  likeContains,
  type PageCursor,
} from '#/data/sql.js'
import { noRowsOnBadUuid } from '#/db/errors.js'
import type { DbOrTx } from '#/db/index.js'
import { cinemaDownloadJobs } from '#/db/schemas/cinema/requests.js'
import { and, ilike, inArray } from 'drizzle-orm'

import type { DownloadJobRow, DownloadJobStatusValue } from './types.js'

/** One page of jobs, newest first, starting after the cursor. No statuses means every status. */
export async function getDownloadJobPage(
  db: DbOrTx,
  page: {
    after?: PageCursor
    limit: number
    statuses?: DownloadJobStatusValue[]
    /** Matches part of the job's title, ignoring case. */
    query?: string
  },
): Promise<DownloadJobRow[]> {
  const t = cinemaDownloadJobs
  return db
    .select()
    .from(t)
    .where(
      and(
        page.after ? keysetBeforeTz(t.createdAt, t.id, page.after) : undefined,
        page.statuses?.length ? inArray(t.status, page.statuses) : undefined,
        page.query
          ? ilike(t.displayTitle, likeContains(page.query))
          : undefined,
      ),
    )
    .orderBy(...keysetOrderDesc(t.createdAt, t.id))
    .limit(page.limit)
    .catch(noRowsOnBadUuid)
}
