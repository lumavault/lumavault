import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const API_DIR = fileURLToPath(new URL('../../', import.meta.url))

interface RunResult {
  code: number | null
  /** The JSON log line the crash wrote. */
  line: { level: string; msg: string; err: { message: string; stack: string } }
}

// Runs a module snippet in a fresh node process from the API folder, so the #/ alias resolves to src.
function runNode(script: string): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      { cwd: API_DIR },
      (err, stdout) => {
        const last = stdout.trim().split('\n').at(-1) ?? '{}'
        resolve({
          code: err ? (err.code as number) : 0,
          line: JSON.parse(last),
        })
      },
    )
  })
}

describe('installCrashHandlers', () => {
  it('logs an unhandled rejection with its stack and exits with code 1', async () => {
    const { code, line } = await runNode(`
      import { installCrashHandlers } from '#/server/crash.js'
      installCrashHandlers()
      setInterval(() => {}, 1000)
      function rejectsLater() { return Promise.reject(new Error('boom from test')) }
      void rejectsLater()
    `)
    expect(code).toBe(1)
    expect(line).toMatchObject({
      level: 'fatal',
      msg: 'unhandled rejection',
      err: { message: 'boom from test' },
    })
    expect(line.err.stack).toContain('at rejectsLater')
  })

  it('logs an uncaught exception with its stack and exits with code 1', async () => {
    const { code, line } = await runNode(`
      import { installCrashHandlers } from '#/server/crash.js'
      installCrashHandlers()
      setInterval(() => {}, 1000)
      function throwsLater() { throw new Error('thrown from test') }
      setTimeout(throwsLater, 0)
    `)
    expect(code).toBe(1)
    expect(line).toMatchObject({
      level: 'fatal',
      msg: 'uncaught exception',
      err: { message: 'thrown from test' },
    })
    expect(line.err.stack).toContain('at Timeout.throwsLater')
  })
})
