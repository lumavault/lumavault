import { create } from '@bufbuild/protobuf'
import {
  WatchProgressSchema,
  type WatchProgress,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

export function watched(): WatchProgress {
  return create(WatchProgressSchema, {
    positionMs: 59_000n,
    durationMs: 60_000n,
    finished: true,
    watchCount: 1,
  })
}

export function partWatched(updatedAtSeconds = 1_700_000_000n): WatchProgress {
  return create(WatchProgressSchema, {
    positionMs: 30_000n,
    durationMs: 60_000n,
    updatedAt: { seconds: updatedAtSeconds },
  })
}
