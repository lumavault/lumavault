import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { useViewer } from '@lumavault/ui/household'
import { createFileRoute } from '@tanstack/react-router'
import { HouseholdInvitesCard } from '#/components/household/household-invites-card'
import { HouseholdMembersCard } from '#/components/household/household-members-card'
import { InviteMemberButton } from '#/components/household/invite-member-button'
import { StorageSummaryCard } from '#/components/household/storage-summary-card'
import { UsersIcon } from 'lucide-react'

function HouseholdPage() {
  const viewer = useViewer()

  if (!viewer.household) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <PageHeader
          icon={UsersIcon}
          title="Household"
          description="View storage usage and manage household members."
        />
        <EmptyState
          icon={<UsersIcon />}
          title="No household yet"
          description="Ask a household Admin or the server owner for an invite link to join or create a household."
        />
      </div>
    )
  }

  const capBytes = viewer.household.allowance?.storageCapBytes ?? 0n

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <PageHeader
        icon={UsersIcon}
        title={viewer.household.name}
        description="Storage quota, household members, and member invitations."
        actions={viewer.isHouseholdAdmin ? <InviteMemberButton /> : null}
      />

      {viewer.usage ? (
        <StorageSummaryCard
          usage={viewer.usage}
          capBytes={capBytes}
          title="Storage"
          detailed
        />
      ) : null}

      <HouseholdMembersCard />

      {viewer.isHouseholdAdmin ? <HouseholdInvitesCard /> : null}
    </div>
  )
}

export const Route = createFileRoute('/_portal/household')({
  component: HouseholdPage,
})
