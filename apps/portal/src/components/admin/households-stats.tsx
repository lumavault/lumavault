import type { HouseholdSummary } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { StatStrip } from '@lumavault/ui/components/ui/custom/stat-strip'
import {
  computeStorageSummary,
  formatBytes,
} from '@lumavault/ui/lib/format-bytes'
import {
  Building2Icon,
  HardDriveIcon,
  OctagonAlertIcon,
  UsersIcon,
} from 'lucide-react'

export interface HouseholdsStatsProps {
  households: readonly HouseholdSummary[]
  /** True when the list is one page of several, so the totals say so. */
  partial: boolean
}

export function HouseholdsStats({ households, partial }: HouseholdsStatsProps) {
  let usedBytes = 0n
  let members = 0
  let overCap = 0
  for (const item of households) {
    usedBytes += item.usage?.usedBytes ?? 0n
    members += item.memberCount
    const capBytes = item.household?.allowance?.storageCapBytes ?? 0n
    if (item.usage && computeStorageSummary(item.usage, capBytes).isOverCap) {
      overCap += 1
    }
  }

  return (
    <StatStrip
      note={partial ? 'Totals for the households on this page.' : undefined}
      items={[
        {
          label: partial ? 'Households shown' : 'Total households',
          value: households.length,
          icon: Building2Icon,
        },
        {
          label: 'Storage used',
          value: formatBytes(usedBytes),
          icon: HardDriveIcon,
        },
        { label: 'Seats in use', value: members, icon: UsersIcon },
        {
          label: 'Above cap',
          value: overCap,
          icon: OctagonAlertIcon,
          tone: overCap > 0 ? 'danger' : 'default',
        },
      ]}
    />
  )
}
