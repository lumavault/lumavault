import { DELETE_BATCH_MAX_IDS } from '#/components/admin/cinema/constants'
import { deleteBatches } from '#/components/admin/cinema/delete-batches'
import { describe, expect, it } from 'vitest'

describe('deleteBatches', () => {
  it('keeps a usual selection in one request and splits a larger one at the limit', () => {
    expect(deleteBatches([])).toEqual([])
    expect(deleteBatches(['a', 'b'])).toEqual([['a', 'b']])

    const ids = Array.from({ length: DELETE_BATCH_MAX_IDS + 1 }, (_, i) =>
      String(i),
    )
    const batches = deleteBatches(ids)
    expect(batches.map((batch) => batch.length)).toEqual([
      DELETE_BATCH_MAX_IDS,
      1,
    ])
    expect(batches.flat()).toEqual(ids)
  })
})
