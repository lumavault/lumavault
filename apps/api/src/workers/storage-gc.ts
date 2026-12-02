import type { ApiModule } from '#/server/modules.js'

export const STORAGE_GC_WORKER_ID = 'storage-gc'

function formatDeletedSummary(
  deleted: number,
  ignoreGracePeriod: boolean,
): string {
  const base =
    deleted === 0
      ? 'No unreferenced files deleted'
      : deleted === 1
        ? 'Deleted 1 unreferenced file'
        : `Deleted ${deleted} unreferenced files`
  return ignoreGracePeriod ? `${base} (grace period ignored)` : base
}

export const module: ApiModule = {
  name: 'storage-gc',
  workers: [
    {
      id: STORAGE_GC_WORKER_ID,
      name: 'Storage chunk GC',
      description:
        'Deletes unreferenced chunk files and stale upload temp files from Gateway physical storage.',
      schedule: 'Every 1 hour (24h grace period)',
      supportsIgnoreGracePeriod: true,
      async run(ctx, { ignoreGracePeriod }) {
        const deleted = await ctx.gateway.runGarbageCollection(
          ignoreGracePeriod ? { gracePeriodMs: 0 } : {},
        )
        return formatDeletedSummary(deleted, ignoreGracePeriod)
      },
    },
  ],
}
