import type { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import type { DataTableColumnMeta } from '@lumavault/ui/data-table'
import { appLabel } from '@lumavault/ui/household'
import { APP_CATALOG, type AppMeta } from '#/lib/apps'

const APP_ICONS = new Map<App, AppMeta['icon']>(
  APP_CATALOG.map((item) => [item.app, item.icon]),
)

/** Select filter choices for an apps column whose accessor returns appLabels. */
export const APP_FILTER_OPTIONS: NonNullable<
  DataTableColumnMeta['filterOptions']
> = APP_CATALOG.map((item) => ({
  label: item.title,
  value: appLabel(item.app),
  icon: item.icon,
}))

/** App names for filtering and search, so typing "cinema" finds the row. */
export function appLabels(apps: readonly App[] | undefined): string[] {
  return (apps ?? []).map((app) => appLabel(app))
}

export function AppBadges({ apps }: { apps: readonly App[] | undefined }) {
  return (
    <div className="flex flex-wrap gap-1">
      {(apps ?? []).map((app) => {
        const Icon = APP_ICONS.get(app)
        return (
          <Badge key={app} variant="secondary" className="pl-1.5">
            {Icon ? <Icon /> : null}
            {appLabel(app)}
          </Badge>
        )
      })}
    </div>
  )
}
