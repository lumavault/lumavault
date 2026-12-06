import type { CapUnit } from '#/lib/storage-cap'

const DAY_MS = 24 * 60 * 60 * 1000

/** API keys this close to expiry get an "Expires soon" badge. */
export const API_KEY_EXPIRING_SOON_MS = 14 * DAY_MS

/** Household invites this close to expiry are called out on the invites page. */
export const INVITE_EXPIRING_SOON_DAYS = 3
export const INVITE_EXPIRING_SOON_MS = INVITE_EXPIRING_SOON_DAYS * DAY_MS

/** A household at or above this share of its cap shows an amber storage bar. */
export const NEAR_CAP_PERCENT = 90

/** How long a copy button shows its check mark before it resets. */
export const COPIED_RESET_MS = 2000

export interface StorageCapPreset {
  id: string
  label: string
  amount: string
  unit: CapUnit
}

/** One-click storage caps offered in the invite and allowance forms. */
export const STORAGE_CAP_PRESETS: readonly StorageCapPreset[] = [
  { id: '100gb', label: '100 GB', amount: '100', unit: 'GB' },
  { id: '500gb', label: '500 GB', amount: '500', unit: 'GB' },
  { id: '1tb', label: '1 TB', amount: '1', unit: 'TB' },
  { id: '2tb', label: '2 TB', amount: '2', unit: 'TB' },
]

export interface ExpiryPreset {
  id: string
  label: string
  days?: number
  months?: number
}

/** Quick expiry choices under the API key date picker. */
export const API_KEY_EXPIRY_PRESETS: readonly ExpiryPreset[] = [
  { id: '30d', label: '30 days', days: 30 },
  { id: '90d', label: '90 days', days: 90 },
  { id: '6m', label: '6 months', months: 6 },
  { id: '1y', label: '1 year', months: 12 },
]

/** Pressed look for preset chips; the ring color stays bright in dark mode where primary is deep. */
export const CHOICE_PRESSED_CLASSES =
  'aria-pressed:border-ring/70 aria-pressed:bg-ring/10 aria-pressed:text-foreground dark:aria-pressed:bg-ring/15'
