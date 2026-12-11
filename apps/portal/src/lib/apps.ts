import type * as React from 'react'
import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { FilmIcon, Gamepad2Icon, ImageIcon } from 'lucide-react'

/** One media app a household can enable, as the portal presents it. */
export interface AppMeta {
  app: App.PHOTOS | App.CINEMA | App.ARCADE
  title: string
  description: string
  icon: React.ComponentType<{ className?: string }>
}

export const APP_CATALOG: readonly AppMeta[] = [
  {
    app: App.PHOTOS,
    title: 'Photos',
    description: 'Browse timelines, shared albums, and Live Photos.',
    icon: ImageIcon,
  },
  {
    app: App.CINEMA,
    title: 'Cinema',
    description: 'Stream movies and series in 4K with synced progress.',
    icon: FilmIcon,
  },
  {
    app: App.ARCADE,
    title: 'Arcade',
    description: 'Manage your console ROM library and versioned saves.',
    icon: Gamepad2Icon,
  },
]
