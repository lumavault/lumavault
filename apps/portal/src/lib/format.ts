import { ConnectError } from '@connectrpc/connect'
import { formatMinutes } from '@lumavault/ui/lib/format-speed'

export function rpcErrorMessage(
  err: unknown,
  fallback = 'Something went wrong. Please try again.',
): string {
  if (err instanceof ConnectError) {
    return err.rawMessage
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return fallback
}

export function formatDate(
  value: { seconds: bigint } | Date | string | null | undefined,
  fallback = '—',
): string {
  if (!value) return fallback
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : new Date(Number(value.seconds) * 1000)
  if (Number.isNaN(date.getTime())) return fallback
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

export function formatDateTime(
  value: { seconds: bigint } | Date | string | null | undefined,
  fallback = '—',
): string {
  if (!value) return fallback
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : new Date(Number(value.seconds) * 1000)
  if (Number.isNaN(date.getTime())) return fallback
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  })
}

/**
 * A duration in the largest units that read well: 850 ms, 8.5 s, 45 s, 14 min 5 s, then hours
 * and whole minutes from one hour up, such as 2 h 14 min.
 */
export function formatDurationMs(ms: bigint | number): string {
  const value = Number(ms)
  if (value < 1000) {
    return `${Math.round(value)} ms`
  }
  const seconds = value / 1000
  if (seconds < 10) {
    return `${seconds.toFixed(1)} s`
  }
  const total = Math.round(seconds)
  if (total < 60) {
    return `${total} s`
  }
  if (total < 3600) {
    const rest = total % 60
    const minutes = Math.floor(total / 60)
    return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`
  }
  return formatMinutes(Math.round(total / 60))
}

/** Two letters for an avatar fallback, from the name or else the email. */
export function initialsFor(
  name: string | undefined,
  email: string | undefined,
) {
  const source = name?.trim() || email?.trim() || 'U'
  const parts = source.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`.toUpperCase()
  }
  return source.slice(0, 2).toUpperCase()
}
