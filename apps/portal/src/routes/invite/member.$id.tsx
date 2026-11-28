import { createFileRoute } from '@tanstack/react-router'
import {
  InviteRedemption,
  inviteSearch,
} from '#/components/invite/invite-redemption'

function MemberInviteRoute() {
  const { id } = Route.useParams()
  const { error } = Route.useSearch()
  return (
    <InviteRedemption
      inviteRef={{ case: 'memberInviteId', value: id }}
      invitePath={`/invite/member/${id}`}
      urlError={error}
    />
  )
}

export const Route = createFileRoute('/invite/member/$id')({
  validateSearch: inviteSearch,
  component: MemberInviteRoute,
})
