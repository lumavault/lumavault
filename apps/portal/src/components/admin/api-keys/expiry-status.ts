import type { ApiKey } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { API_KEY_EXPIRING_SOON_MS } from '#/components/admin/constants'

export type ExpiryStatus = 'never' | 'active' | 'soon' | 'expired'

export function expiryStatus(key: ApiKey, now: number): ExpiryStatus {
  if (!key.expiresAt) return 'never'
  const expiresMs = Number(key.expiresAt.seconds) * 1000
  if (expiresMs <= now) return 'expired'
  if (expiresMs - now <= API_KEY_EXPIRING_SOON_MS) return 'soon'
  return 'active'
}
