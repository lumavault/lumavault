import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { APP_CATALOG } from '#/lib/apps'

import { AppCard } from './app-card'

export interface AppLauncherProps {
  enabledApps: readonly App[]
  appUrls: Record<App.PHOTOS | App.CINEMA | App.ARCADE, string>
}

export function AppLauncher({ enabledApps, appUrls }: AppLauncherProps) {
  const enabledSet = new Set(enabledApps)
  const enabledCards = APP_CATALOG.filter((item) => enabledSet.has(item.app))

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-sm font-medium text-muted-foreground">Apps</h2>
      {enabledCards.length === 0 ? (
        <EmptyState
          title="No apps enabled"
          description="Ask the server owner to enable Photos, Cinema, or Arcade for your household."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          {enabledCards.map((item) => (
            <AppCard
              key={item.app}
              title={item.title}
              description={item.description}
              icon={item.icon}
              href={appUrls[item.app]}
            />
          ))}
        </div>
      )}
    </div>
  )
}
