// Process-level crash handling: log what escaped, then exit so the supervisor restarts a clean process.
import { rootLogger } from '#/lib/logger.js'

/**
 * Logs any uncaught exception or unhandled promise rejection with its stack, then exits with
 * code 1. Call once, before anything else starts.
 */
export function installCrashHandlers(): void {
  process.on('uncaughtException', (err) => crash('uncaught exception', err))
  process.on('unhandledRejection', (reason) =>
    crash('unhandled rejection', reason),
  )
}

function crash(kind: string, err: unknown): never {
  // The log destination writes synchronously, so the line is out before exit.
  rootLogger.fatal({ err }, kind)
  process.exit(1)
}
