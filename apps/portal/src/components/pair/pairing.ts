import {
  APP_RETURN_TARGETS,
  PAIRING_CODE_LENGTH,
  type AppReturnTarget,
} from './constants'

export function resolveAppReturnTarget(
  app: string | undefined,
): AppReturnTarget | null {
  if (!app) {
    return null
  }
  const key = app.trim().toLowerCase()
  if (!Object.hasOwn(APP_RETURN_TARGETS, key)) {
    return null
  }
  return APP_RETURN_TARGETS[key] ?? null
}

export function normalizePairingCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, PAIRING_CODE_LENGTH)
}
