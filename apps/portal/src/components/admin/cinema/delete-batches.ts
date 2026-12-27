import { DELETE_BATCH_MAX_IDS } from '#/components/admin/cinema/constants'

/** Splits IDs into the groups one delete request can carry, so a usual delete is one request. */
export function deleteBatches(ids: string[]): string[][] {
  const batches: string[][] = []
  for (let start = 0; start < ids.length; start += DELETE_BATCH_MAX_IDS) {
    batches.push(ids.slice(start, start + DELETE_BATCH_MAX_IDS))
  }
  return batches
}
