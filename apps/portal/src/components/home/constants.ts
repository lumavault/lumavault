import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

/** Greeting by local hour. Each entry applies from its hour until the next entry starts. */
export const GREETINGS_BY_HOUR = [
  { fromHour: 0, text: 'Up late' },
  { fromHour: 5, text: 'Good morning' },
  { fromHour: 12, text: 'Good afternoon' },
  { fromHour: 17, text: 'Good evening' },
  { fromHour: 22, text: 'Up late' },
] as const

/** Keys that open the enabled apps on Home, by their position in the launcher. */
export const APP_SHORTCUT_KEYS = ['1', '2', '3'] as const

/** Icon tile tint per app, so each card reads as its own product at a glance. */
export const APP_ACCENT_CLASSES: Record<
  App.PHOTOS | App.CINEMA | App.ARCADE,
  string
> = {
  [App.PHOTOS]:
    'bg-linear-to-br from-amber-400/20 to-rose-500/15 text-amber-600 ring-amber-500/25 dark:text-amber-300',
  [App.CINEMA]:
    'bg-linear-to-br from-indigo-400/20 to-violet-500/15 text-indigo-600 ring-indigo-500/25 dark:text-indigo-300',
  [App.ARCADE]:
    'bg-linear-to-br from-fuchsia-400/20 to-pink-500/15 text-fuchsia-600 ring-fuchsia-500/25 dark:text-fuchsia-300',
}
