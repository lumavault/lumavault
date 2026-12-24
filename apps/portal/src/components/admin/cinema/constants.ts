import type * as React from 'react'
import {
  DownloadIcon,
  FileQuestionMarkIcon,
  FilmIcon,
  HistoryIcon,
  SettingsIcon,
  TvIcon,
} from 'lucide-react'

/** Most IDs one delete request may carry. The API rejects more. */
export const DELETE_BATCH_MAX_IDS = 500

export type LibraryTabKey = 'movies' | 'series' | 'unmatched'

/** Single-key shortcuts on the Cinema admin page. Each must stay unique on the page. */
export const CINEMA_SHORTCUTS = {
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

export type CinemaSectionKey =
  'library' | 'downloads' | 'settings' | 'evictions'

/** The page's sections in display order. Each is one tab, named in the URL's tab parameter. */
export const CINEMA_SECTIONS: readonly {
  value: CinemaSectionKey
  label: string
  icon: React.ComponentType<{ className?: string }>
}[] = [
  { value: 'library', label: 'Library', icon: FilmIcon },
  { value: 'downloads', label: 'Downloads', icon: DownloadIcon },
  { value: 'settings', label: 'Settings', icon: SettingsIcon },
  { value: 'evictions', label: 'Evictions', icon: HistoryIcon },
]

/** The section a tab parameter names, or the library when it names none. */
export function cinemaSectionFromSearch(value: unknown): CinemaSectionKey {
  return (
    CINEMA_SECTIONS.find((section) => section.value === value)?.value ??
    'library'
  )
}

/** Usage share where eviction brings the library back down to, as the storage cap dialog explains. */
export const STORAGE_EVICTION_TARGET_PERCENT = 80

/** Usage share past which the coldest titles start being evicted. */
export const STORAGE_EVICTION_START_PERCENT = 90
