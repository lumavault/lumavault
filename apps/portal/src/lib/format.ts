import { ConnectError } from '@connectrpc/connect'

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

export function formatDurationMs(ms: bigint | number): string {
  const value = Number(ms)
  if (value < 1000) {
    return `${value} ms`
  }
  const seconds = value / 1000
  if (seconds < 60) {
    return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`
  }
  const minutes = Math.floor(seconds / 60)
  const remSeconds = Math.round(seconds % 60)
  return `${minutes}m ${remSeconds}s`
}
