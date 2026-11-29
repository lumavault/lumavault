import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { hasEnabledApp, type ViewerState } from '@lumavault/ui/household'

// Mirrors the API's Cinema guard: households with Cinema turned on, plus any Super-Admin.
export function canWatchCinema(
  viewer: Pick<ViewerState, 'isSuperAdmin' | 'enabledApps'>,
): boolean {
  return viewer.isSuperAdmin || hasEnabledApp(viewer.enabledApps, App.CINEMA)
}
