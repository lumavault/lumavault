// Process-level crash handling: log what escaped, then exit so the supervisor restarts a clean process.
import { writeSync } from 'node:fs'
import { inspect } from 'node:util'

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
  // A synchronous write, so the log is not lost when stderr is a pipe and exit comes next.
  writeSync(process.stderr.fd, `${kind}: ${inspect(err)}\n`)
  process.exit(1)
}
