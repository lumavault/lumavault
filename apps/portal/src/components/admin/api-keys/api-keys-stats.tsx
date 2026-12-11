import type { ApiKey } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { StatStrip } from '@lumavault/ui/components/ui/custom/stat-strip'
import {
  CircleCheckIcon,
  CircleOffIcon,
  HourglassIcon,
  InfinityIcon,
} from 'lucide-react'

import { expiryStatus, type ExpiryStatus } from './expiry-status'

export function ApiKeysStats({ keys }: { keys: readonly ApiKey[] }) {
  const now = Date.now()
  const counts: Record<ExpiryStatus, number> = {
    active: 0,
    soon: 0,
    expired: 0,
    never: 0,
  }
  for (const key of keys) counts[expiryStatus(key, now)] += 1

  return (
    <StatStrip
      items={[
        {
          label: 'Active keys',
          value: counts.active + counts.never + counts.soon,
          icon: CircleCheckIcon,
        },
        {
          label: 'Expiring soon',
          value: counts.soon,
          icon: HourglassIcon,
          tone: counts.soon > 0 ? 'warning' : 'default',
        },
        {
          label: 'Expired keys',
          value: counts.expired,
          icon: CircleOffIcon,
          tone: counts.expired > 0 ? 'danger' : 'default',
        },
        { label: 'No expiry', value: counts.never, icon: InfinityIcon },
      ]}
    />
  )
}
