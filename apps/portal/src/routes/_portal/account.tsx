import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { useViewer } from '@lumavault/ui/household'
import { createFileRoute } from '@tanstack/react-router'
import { PasskeysCard } from '#/components/account/passkeys-card'
import { PasswordCard } from '#/components/account/password-card'
import { ProfileCard } from '#/components/account/profile-card'
import { UserCircleIcon } from 'lucide-react'

function AccountPage() {
  const viewer = useViewer()

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <PageHeader
        icon={UserCircleIcon}
        title="Account"
        description="Manage your profile, passkeys, and password."
      />

      <ProfileCard
        name={viewer.user?.name}
        email={viewer.user?.email}
        imageUrl={viewer.user?.imageUrl}
        householdName={viewer.household?.name}
        role={viewer.role}
        isSuperAdmin={viewer.isSuperAdmin}
      />

      <PasskeysCard />

      <PasswordCard />
    </div>
  )
}

export const Route = createFileRoute('/_portal/account')({
  component: AccountPage,
})
