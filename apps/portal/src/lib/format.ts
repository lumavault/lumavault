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
