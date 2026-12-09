import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const API_DIR = fileURLToPath(new URL('../../', import.meta.url))

interface RunResult {
  code: number | null
  stderr: string
}

// Runs a module snippet in a fresh node process from the API folder, so the #/ alias resolves to src.
function runNode(script: string): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      { cwd: API_DIR },
      (err, _stdout, stderr) => {
        resolve({ code: err ? (err.code as number) : 0, stderr })
      },
    )
  })
}

describe('installCrashHandlers', () => {
  it('logs an unhandled rejection with its stack and exits with code 1', async () => {
    const { code, stderr } = await runNode(`
      import { installCrashHandlers } from '#/server/crash.js'
      installCrashHandlers()
      setInterval(() => {}, 1000)
      function rejectsLater() { return Promise.reject(new Error('boom from test')) }
      void rejectsLater()
    `)
    expect(code).toBe(1)
    expect(stderr).toContain('unhandled rejection: Error: boom from test')
    expect(stderr).toContain('at rejectsLater')
  })

  it('logs an uncaught exception with its stack and exits with code 1', async () => {
    const { code, stderr } = await runNode(`
      import { installCrashHandlers } from '#/server/crash.js'
      installCrashHandlers()
      setInterval(() => {}, 1000)
      function throwsLater() { throw new Error('thrown from test') }
      setTimeout(throwsLater, 0)
    `)
    expect(code).toBe(1)
    expect(stderr).toContain('uncaught exception: Error: thrown from test')
    expect(stderr).toContain('at Timeout.throwsLater')
  })
})
