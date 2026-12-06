import type * as React from 'react'
import { FileQuestionMarkIcon, FilmIcon, TvIcon } from 'lucide-react'

export type LibraryTabKey = 'movies' | 'series' | 'unmatched'

/** Single-key shortcuts on the Cinema admin page. Each must stay unique on the page. */
export const CINEMA_SHORTCUTS = {
  upload: 'u',
  searchLibrary: '/',
  addSource: 'c',
  editStorageCap: 'e',
} as const

/** The library tabs in display order, with the number key that shows each one. */
export const LIBRARY_TABS: readonly {
  value: LibraryTabKey
  label: string
  actionLabel: string
  keys: string
  icon: React.ComponentType<{ className?: string }>
}[] = [
  {
    value: 'movies',
    label: 'Movies',
    actionLabel: 'Show movies',
    keys: '1',
    icon: FilmIcon,
  },
  {
    value: 'series',
    label: 'Series',
    actionLabel: 'Show series',
    keys: '2',
    icon: TvIcon,
  },
  {
    value: 'unmatched',
    label: 'Unmatched',
    actionLabel: 'Show unmatched files',
    keys: '3',
    icon: FileQuestionMarkIcon,
  },
]

/** Usage share where eviction brings the library back down to, as the storage cap dialog explains. */
export const STORAGE_EVICTION_TARGET_PERCENT = 80

/** Usage share past which the coldest titles start being evicted. */
export const STORAGE_EVICTION_START_PERCENT = 90
