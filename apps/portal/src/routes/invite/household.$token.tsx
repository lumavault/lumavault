import { createFileRoute } from '@tanstack/react-router'
import {
  InviteRedemption,
  inviteSearch,
} from '#/components/invite/invite-redemption'

function HouseholdInviteRoute() {
  const { token } = Route.useParams()
  const { error } = Route.useSearch()
  return (
    <InviteRedemption
      inviteRef={{ case: 'householdInviteToken', value: token }}
      invitePath={`/invite/household/${token}`}
      urlError={error}
    />
  )
}

export const Route = createFileRoute('/invite/household/$token')({
  validateSearch: inviteSearch,
  component: HouseholdInviteRoute,
})
