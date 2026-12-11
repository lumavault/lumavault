import * as React from 'react'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { ShortcutRegistration } from '@lumavault/ui/shortcuts'
import { APP_CATALOG } from '#/lib/apps'
import { LayoutGridIcon } from 'lucide-react'

import { AppCard } from './app-card'
import { APP_ACCENT_CLASSES, APP_SHORTCUT_KEYS } from './constants'

export interface AppLauncherProps {
  enabledApps: readonly App[]
  appUrls: Record<App.PHOTOS | App.CINEMA | App.ARCADE, string>
}

export function AppLauncher({ enabledApps, appUrls }: AppLauncherProps) {
  const headingId = React.useId()
  const enabledSet = new Set(enabledApps)
  const enabledCards = APP_CATALOG.filter((item) => enabledSet.has(item.app))

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-sm font-medium text-muted-foreground">
        Apps
      </h2>
      {enabledCards.length === 0 ? (
        <EmptyState
          icon={<LayoutGridIcon />}
          title="No apps enabled"
          description="Ask the server owner to enable Photos, Cinema, or Arcade for your household."
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          {enabledCards.map((item, index) => {
            const shortcut = APP_SHORTCUT_KEYS[index]
            const href = appUrls[item.app]
            return (
              <React.Fragment key={item.app}>
                {/* Hidden from the palette, which already lists every app under Apps. */}
                {shortcut ? (
                  <ShortcutRegistration
                    id={`home.open-app.${item.app}`}
                    label={`Open ${item.title}`}
                    group="Actions"
                    keys={shortcut}
                    icon={item.icon}
                    hidden
                    run={() => window.location.assign(href)}
                  />
                ) : null}
                <AppCard
                  title={item.title}
                  description={item.description}
                  icon={item.icon}
                  href={href}
                  accentClassName={APP_ACCENT_CLASSES[item.app]}
                  shortcut={shortcut}
                />
              </React.Fragment>
            )
          })}
        </div>
      )}
    </section>
  )
}
