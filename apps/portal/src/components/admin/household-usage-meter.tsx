import {
  computeStorageSummary,
  formatBytes,
  formatStorageCap,
} from '@lumavault/ui/lib/format-bytes'
import { cn } from '@lumavault/ui/lib/utils'
import { HardDriveIcon, UsersIcon } from 'lucide-react'

import { NEAR_CAP_PERCENT } from './constants'

export interface HouseholdUsageMeterProps {
  usedBytes: bigint
  reservedBytes: bigint
  capBytes: bigint
  memberCount: number
  pendingInviteCount: number
  memberLimit: number
}

function Meter({ percent, over }: { percent: number; over: boolean }) {
  return (
    <div
      aria-hidden="true"
      className="h-1 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn(
          'h-full rounded-full bg-primary',
          percent >= NEAR_CAP_PERCENT && 'bg-amber-500',
          over && 'bg-destructive',
        )}
        style={{ width: `${Math.min(Math.max(percent, 2), 100)}%` }}
      />
    </div>
  )
}

/** Current storage and seat usage, shown above the allowance form so edits have context. */
export function HouseholdUsageMeter({
  usedBytes,
  reservedBytes,
  capBytes,
  memberCount,
  pendingInviteCount,
  memberLimit,
}: HouseholdUsageMeterProps) {
  const storage = computeStorageSummary(
    { usedBytes, reservedBytes, remainingBytes: 0n },
    capBytes,
  )
  const seats = memberCount + pendingInviteCount
  const seatPercent = memberLimit > 0 ? (seats / memberLimit) * 100 : 0

  return (
    <div className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/30 p-3">
      <div className="flex flex-col gap-1.5">
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <HardDriveIcon aria-hidden="true" className="size-3.5" />
          Storage in use
        </span>
        <span className="lv-num font-medium">
          {formatBytes(usedBytes)}
          <span className="font-normal text-muted-foreground">
            {' '}
            of {formatStorageCap(capBytes)}
          </span>
        </span>
        {storage.isUnlimited ? null : (
          <Meter percent={storage.percentUsed} over={storage.isOverCap} />
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <UsersIcon aria-hidden="true" className="size-3.5" />
          Seats taken
        </span>
        <span className="lv-num font-medium">
          {seats}
          <span className="font-normal text-muted-foreground">
            {' '}
            of {memberLimit}
            {pendingInviteCount > 0 ? ` (${pendingInviteCount} pending)` : ''}
          </span>
        </span>
        <Meter percent={seatPercent} over={seats > memberLimit} />
      </div>
    </div>
  )
}
