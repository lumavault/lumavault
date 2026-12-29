import type { DbOrTx } from '#/db/index.js'
import { cinemaMediaFiles } from '#/db/schemas/cinema.js'

import type { MediaFileRow, NewMediaFile } from './types.js'

/** Records a new unmatched original media file. */
export async function createMediaFile(
  db: DbOrTx,
  input: NewMediaFile,
): Promise<MediaFileRow> {
  const [row] = await db
    .insert(cinemaMediaFiles)
    .values({
      filename: input.filename,
      kind: 'original',
      conversionRuleVersion: input.conversionRuleVersion ?? null,
      backfillState: input.backfillState ?? null,
      backfillReason: input.backfillReason ?? null,
      pendingCopyKinds: input.pendingCopyKinds ?? [],
      pendingCopiesUntil: input.pendingCopiesUntil ?? null,
      ...input.quality,
      ...(input.addedAt ? { addedAt: input.addedAt } : {}),
    })
    .returning()
  return row!
}
