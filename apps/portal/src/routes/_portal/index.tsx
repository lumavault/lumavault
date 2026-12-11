import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { PageHeader } from '@lumavault/ui/components/ui/custom/page-header'
import { useViewer } from '@lumavault/ui/household'
import { createFileRoute, Link } from '@tanstack/react-router'
import { AppLauncher } from '#/components/home/app-launcher'
import { HomeGreeting } from '#/components/home/home-greeting'
import { StorageSummaryCard } from '#/components/household/storage-summary-card'
import { portalConfig } from '#/config'
import { ArrowRightIcon, HomeIcon } from 'lucide-react'

function HomePage() {
  const viewer = useViewer()

  if (!viewer.household) {
    return (
      <div className="flex flex-1 flex-col gap-6">
        <PageHeader
          icon={HomeIcon}
          title={`Welcome${viewer.user?.name ? `, ${viewer.user.name}` : ''}`}
          description="Your LumaVault account is active, but you are not in a household yet."
        />
        <EmptyState
          icon={<HomeIcon />}
          title="No household yet"
          description="Ask a household Admin or the server owner for an invite link to join or create a household."
        />
      </div>
    )
  }

  const capBytes = viewer.household.allowance?.storageCapBytes ?? 0n

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        icon={HomeIcon}
        title={viewer.household.name}
        description={
          <HomeGreeting name={viewer.user?.name} role={viewer.role} />
        }
      />

      {viewer.usage ? (
        <StorageSummaryCard
          usage={viewer.usage}
          capBytes={capBytes}
          footer={
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link to="/household" />}
            >
              Manage household
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          }
        />
      ) : null}

      <AppLauncher
        enabledApps={viewer.enabledApps}
        appUrls={portalConfig.appUrls}
      />
    </div>
  )
}

export const Route = createFileRoute('/_portal/')({
  component: HomePage,
})
