import {
  GarbageCollectionRefusal,
  type GarbageCollectionSweep,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { formatDateTime, rpcErrorMessage } from '#/lib/format'

export interface LastSweepState {
  sweep: GarbageCollectionSweep | undefined
  isPending: boolean
  error: unknown
}

// Plain advice for each refusal, shared by the card and the approve dialog.
export function refusalAdvice(
  refusal: GarbageCollectionRefusal,
  deleteChunks: bigint,
): string {
  switch (refusal) {
    case GarbageCollectionRefusal.TOO_LARGE:
      return `It would delete more than half of all stored chunks (${deleteChunks.toString()} chunks). If you meant to delete that much, approve one sweep.`
    case GarbageCollectionRefusal.NO_REFERENCES:
      return `No object uses any chunk, yet ${deleteChunks.toString()} chunks would be deleted. This is what a missing or wrong data folder mount looks like. Check the Gateway's data folder mounts.`
    case GarbageCollectionRefusal.DAMAGED_MANIFESTS:
      return 'Damaged object manifests sit in quarantine on the Gateway. Repair or delete each quarantined file, and the next sweep will run.'
    default:
      return ''
  }
}

function sweepOutcome(sweep: GarbageCollectionSweep): string {
  if (sweep.refusal !== GarbageCollectionRefusal.UNSPECIFIED) {
    return `Refused. ${refusalAdvice(sweep.refusal, sweep.deleteChunks)}`
  }
  if (sweep.error) {
    return `Failed after deleting ${sweep.deletedCount.toString()} files: ${sweep.error}`
  }
  if (sweep.deletedCount === 0n) {
    return 'Finished with nothing to delete.'
  }
  // deleted_count also counts stale temp files, which delete_bytes does not cover.
  const bytes =
    sweep.deleteChunks > 0n ? ` (${formatBytes(sweep.deleteBytes)})` : ''
  const approved = sweep.allowLargeSweep ? ' Large sweep approved.' : ''
  return `Deleted ${sweep.deletedCount.toString()} unused files${bytes}.${approved}`
}

export function GcSweepSummary({ state }: { state: LastSweepState }) {
  const { sweep } = state
  const stuck =
    sweep !== undefined &&
    (sweep.refusal !== GarbageCollectionRefusal.UNSPECIFIED ||
      sweep.error !== '')

  let body: string
  if (state.error) {
    body = `Could not load the last Gateway sweep: ${rpcErrorMessage(state.error)}`
  } else if (state.isPending) {
    body = 'Loading the last Gateway sweep...'
  } else if (!sweep) {
    body = 'The Gateway has not finished a sweep since it started.'
  } else {
    body = sweepOutcome(sweep)
  }

  return (
    <div
      className={
        stuck
          ? 'rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm'
          : 'rounded-md border bg-muted/40 p-3 text-sm'
      }
    >
      <p className="text-xs font-medium text-muted-foreground">
        Last Gateway sweep
      </p>
      <p className="mt-1 break-words">{body}</p>
      {sweep ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {sweep.onDemand ? 'On-demand sweep' : 'Hourly sweep'} ended{' '}
          {formatDateTime(sweep.finishedAt)}
        </p>
      ) : null}
    </div>
  )
}
