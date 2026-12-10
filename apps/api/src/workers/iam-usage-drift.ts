import { getHouseholdUsageDrift } from '#/data/iam/household/get-household.js'
import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

// Drift does not heal on its own, so an hourly look is soon enough to notice a refund bug.
export const USAGE_DRIFT_INTERVAL_MS = 60 * 60 * 1000
export const IAM_USAGE_DRIFT_WORKER_ID = 'iam-usage-drift'

export interface UsageDriftReport {
  /** Households with at least one counter off. */
  households: number
  /** Counters off, across all households. */
  counters: number
}

/**
 * Compares each household's used bytes with its active claims and reserved bytes with its
 * pending reservations, and logs every mismatch. Changes nothing: drift is for a person to
 * look into, since repairing it would hide the bug that caused it.
 */
export async function reportUsageDrift(
  ctx: Pick<ModuleContext, 'db'>,
): Promise<UsageDriftReport> {
  const report: UsageDriftReport = { households: 0, counters: 0 }
  for (const row of await getHouseholdUsageDrift(ctx.db)) {
    report.households++
    if (row.usedBytes !== row.claimedBytes) {
      report.counters++
      log().warn(
        {
          household_id: row.householdId,
          counter: 'used',
          counter_bytes: row.usedBytes,
          expected_bytes: row.claimedBytes,
        },
        'household usage drift',
      )
    }
    if (row.reservedBytes !== row.pendingBytes) {
      report.counters++
      log().warn(
        {
          household_id: row.householdId,
          counter: 'reserved',
          counter_bytes: row.reservedBytes,
          expected_bytes: row.pendingBytes,
        },
        'household usage drift',
      )
    }
  }
  return report
}

/** The worker's run summary for the Portal's Workers page. */
export function formatUsageDriftSummary(report: UsageDriftReport): string {
  if (report.households === 0) {
    return 'No drift found'
  }
  const households =
    report.households === 1 ? '1 household' : `${report.households} households`
  const counters =
    report.counters === 1 ? '1 counter' : `${report.counters} counters`
  return `${households} drifted (${counters})`
}

let timer: NodeJS.Timeout | undefined

export const module: ApiModule = {
  name: 'iam-usage-drift',
  start(ctx) {
    const tick = () =>
      void ctx.workers.runScheduled(ctx, IAM_USAGE_DRIFT_WORKER_ID)
    tick()
    timer = setInterval(tick, USAGE_DRIFT_INTERVAL_MS)
    timer.unref()
  },
  stop() {
    clearInterval(timer)
    timer = undefined
  },
  workers: [
    {
      id: IAM_USAGE_DRIFT_WORKER_ID,
      name: 'Household usage drift check',
      description:
        'Logs households whose used bytes differ from their stored objects or whose reserved bytes differ from their pending uploads. Changes nothing; drift points to a refund or billing bug to look into.',
      schedule: 'Every 1 hour',
      async run(ctx) {
        return formatUsageDriftSummary(await reportUsageDrift(ctx))
      },
    },
  ],
}
