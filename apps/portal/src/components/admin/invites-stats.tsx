import type { HouseholdInvite } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { StatStrip } from '@lumavault/ui/components/ui/custom/stat-strip'
import { HourglassIcon, MailIcon, UsersIcon } from 'lucide-react'

import { INVITE_EXPIRING_SOON_DAYS, INVITE_EXPIRING_SOON_MS } from './constants'

export function InvitesStats({
  invites,
}: {
  invites: readonly HouseholdInvite[]
}) {
  const now = Date.now()
  let expiringSoon = 0
  let seats = 0
  for (const invite of invites) {
    seats += invite.allowance?.memberLimit ?? 0
    if (!invite.expiresAt) continue
    const remaining = Number(invite.expiresAt.seconds) * 1000 - now
    if (remaining > 0 && remaining <= INVITE_EXPIRING_SOON_MS) expiringSoon += 1
  }

  return (
    <StatStrip
      items={[
        {
          label: 'Waiting to be redeemed',
          value: invites.length,
          icon: MailIcon,
        },
        {
          label: `Expiring within ${INVITE_EXPIRING_SOON_DAYS} days`,
          value: expiringSoon,
          icon: HourglassIcon,
          tone: expiringSoon > 0 ? 'warning' : 'default',
        },
        { label: 'Seats offered', value: seats, icon: UsersIcon },
      ]}
    />
  )
}
