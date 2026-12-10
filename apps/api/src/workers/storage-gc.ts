import { Code, ConnectError, GarbageCollectionRefusal } from '@lumavault/sdk'
import { STORAGE_GC_MIN_GRACE_MS } from '#/constants.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

export const STORAGE_GC_WORKER_ID = 'storage-gc'

// Refusals an approval cannot lift, with what the admin should do about each.
const UNAPPROVABLE_REFUSALS: ReadonlyMap<GarbageCollectionRefusal, string> =
  new Map([
    [
      GarbageCollectionRefusal.NO_REFERENCES,
      'garbage collection refused: no object references any chunk, so check the data folder mounts',
    ],
    [
      GarbageCollectionRefusal.DAMAGED_MANIFESTS,
      'garbage collection refused: damaged object manifests are in quarantine, so repair or delete them first',
    ],
  ])

function formatDeletedSummary(
  deleted: number,
  note: 'minimum grace period' | 'large sweep approved' | undefined,
): string {
  const base =
    deleted === 0
      ? 'No unreferenced files deleted'
      : deleted === 1
        ? 'Deleted 1 unreferenced file'
        : `Deleted ${deleted} unreferenced files`
  return note ? `${base} (${note})` : base
}

/**
 * Whether to lift the Gateway's large-sweep guard for an approved run. Only a too-large
 * refusal is approvable; any other refusal fails the run before anything is deleted.
 */
async function liftGuard(ctx: ModuleContext): Promise<boolean> {
  const { refusal } = await ctx.gateway.previewGarbageCollection()
  const reason = UNAPPROVABLE_REFUSALS.get(refusal)
  if (reason) {
    throw new ConnectError(reason, Code.FailedPrecondition)
  }
  return refusal === GarbageCollectionRefusal.TOO_LARGE
}

export const module: ApiModule = {
  name: 'storage-gc',
  workers: [
    {
      id: STORAGE_GC_WORKER_ID,
      name: 'Storage chunk GC',
      description:
        'Deletes unreferenced chunk files and stale upload temp files from Gateway physical storage.',
      // The Gateway runs the hourly sweep itself, so only manual runs reach the run history.
      schedule:
        'Every 1 hour by the Gateway (24h grace period); only manual runs show here',
      // The Gateway refuses anything shorter, so a forced run uses its 1h minimum grace.
      supportsIgnoreGracePeriod: true,
      supportsAllowLargeSweep: true,
      async run(ctx, { ignoreGracePeriod, allowLargeSweep }) {
        const lifted = allowLargeSweep && (await liftGuard(ctx))
        let deleted: number
        try {
          deleted = await ctx.gateway.runGarbageCollection({
            ...(ignoreGracePeriod && {
              gracePeriodMs: STORAGE_GC_MIN_GRACE_MS,
            }),
            ...(lifted && { allowLargeSweep: true }),
          })
        } catch (err) {
          // The Gateway finishes a sweep after its caller stops waiting, so this is not a failure.
          if (ConnectError.from(err).code === Code.DeadlineExceeded) {
            return 'Sweep may still be running on the Gateway after the API stopped waiting; see the last sweep result'
          }
          throw err
        }
        return formatDeletedSummary(
          deleted,
          ignoreGracePeriod
            ? 'minimum grace period'
            : lifted
              ? 'large sweep approved'
              : undefined,
        )
      },
    },
  ],
}
