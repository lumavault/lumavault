// One JSON logger for the API. Code running inside a request logs through log(), which tags
// each line with that request's id and, once known, its user and household ids.
import { AsyncLocalStorage } from 'node:async_hooks'
import { pino, type Logger } from 'pino'

import { DEFAULT_LOG_LEVEL, LOG_LEVEL_ENV, LOG_LEVELS } from './constants.js'

export type { Logger }

/**
 * Where every line goes. Writes are synchronous so the last lines before a crash exit are kept.
 * Tests spy on its write method to read lines.
 */
export const logDestination = pino.destination({ dest: 1, sync: true })

// A typo stops startup instead of hiding logs.
function levelFromEnv(): string {
  const level = (process.env[LOG_LEVEL_ENV] || DEFAULT_LOG_LEVEL).toLowerCase()
  if (!(LOG_LEVELS as readonly string[]).includes(level)) {
    throw new Error(`${LOG_LEVEL_ENV} must be one of ${LOG_LEVELS.join(', ')}`)
  }
  return level
}

/** The logger for code outside any request, such as startup and background workers. */
export const rootLogger: Logger = pino(
  {
    level: levelFromEnv(),
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
  },
  logDestination,
)

interface RequestScope {
  requestId: string
  fields: Record<string, unknown>
  logger: Logger
}

const scope = new AsyncLocalStorage<RequestScope>()

/** The current request's logger, or the root logger outside a request. */
export function log(): Logger {
  return scope.getStore()?.logger ?? rootLogger
}

/** The current request's id, or undefined outside a request. */
export function currentRequestId(): string | undefined {
  return scope.getStore()?.requestId
}

/** Runs fn with a request scope, so log() and currentRequestId() inside it see this request. */
export function runInRequestScope<T>(requestId: string, fn: () => T): T {
  const fields = { request_id: requestId }
  return scope.run({ requestId, fields, logger: rootLogger.child(fields) }, fn)
}

/** Adds fields to every later line of the current request. Does nothing outside a request. */
export function addRequestLogFields(fields: Record<string, unknown>): void {
  const current = scope.getStore()
  if (current) {
    rebind(current, { ...current.fields, ...fields })
  }
}

/** Swaps the current request's id for one a trusted caller sent. Does nothing outside a request. */
export function adoptRequestId(requestId: string): void {
  const current = scope.getStore()
  if (current) {
    current.requestId = requestId
    rebind(current, { ...current.fields, request_id: requestId })
  }
}

// Rebuilt from the root rather than chained, so a replaced field is not written twice.
function rebind(current: RequestScope, fields: Record<string, unknown>): void {
  current.fields = fields
  current.logger = rootLogger.child(fields)
}

/**
 * Lets a repeating message through at most once per intervalMs for each key. Returns how many
 * were held back since the last one let through, or null when this one should be dropped.
 */
export function createLogThrottle(
  intervalMs: number,
): (key: string) => number | null {
  const seen = new Map<string, { at: number; held: number }>()
  return (key) => {
    const now = Date.now()
    const last = seen.get(key)
    if (last && now - last.at < intervalMs) {
      last.held++
      return null
    }
    seen.set(key, { at: now, held: 0 })
    return last?.held ?? 0
  }
}
