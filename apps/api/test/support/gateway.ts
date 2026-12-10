// Starts a real Go Storage Gateway with ticket checks on, for API tests. Never imported by the server.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { DiskUsage, StorageGateway } from '#/lib/storage-gateway.js'

import { TEST_ENV } from './context.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const READY_TIMEOUT_MS = 30_000

/** A disk so large no upload in a test runs out of it. */
export const ROOMY_DISK: DiskUsage = {
  totalBytes: 10n ** 18n,
  freeBytes: 10n ** 18n,
  lumavaultBytes: 0n,
  reserveBytes: 0n,
  measuredAt: new Date(0),
}

/** A Gateway that only reports a roomy disk, for tests that reserve uploads but store nothing. */
export function createRoomyDiskGateway(): StorageGateway {
  return {
    async getDiskUsage() {
      return ROOMY_DISK
    },
  } as unknown as StorageGateway
}

export interface TestGateway {
  baseUrl: string
  /** Every line the Gateway has written to stdout so far. */
  logLines(): string[]
  stop(): void
}

/** Builds core/cmd/lumavault and runs it with the same ticket secret and service key as TEST_ENV. */
export async function startTestGateway(
  extraEnv: Record<string, string> = {},
): Promise<TestGateway> {
  const dir = mkdtempSync(join(tmpdir(), 'lv-api-gateway-'))
  const bin = join(dir, 'lumavault')
  execFileSync('go', ['build', '-o', bin, './core/cmd/lumavault'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  })
  const proc = spawn(
    bin,
    ['-addr', '127.0.0.1:0', '-data-dir', join(dir, 'data')],
    {
      env: {
        ...process.env,
        LUMAVAULT_TICKET_SECRET: TEST_ENV.LUMAVAULT_TICKET_SECRET,
        LUMAVAULT_SERVICE_KEY: TEST_ENV.LUMAVAULT_SERVICE_KEY,
        LUMAVAULT_GC_INTERVAL: '0',
        // The production reserve is far larger than free disk on dev machines and CI runners.
        LUMAVAULT_FREE_SPACE_RESERVE: '0',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  const stop = () => {
    proc.kill()
    rmSync(dir, { recursive: true, force: true })
  }
  const lines: string[] = []
  try {
    const addr = await listeningAddr(proc, lines)
    return { baseUrl: `http://${addr}`, logLines: () => [...lines], stop }
  } catch (err) {
    stop()
    throw err
  }
}

// Resolves with the listen address, and keeps appending every stdout line to lines.
function listeningAddr(proc: ChildProcess, lines: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('gateway did not log its address')),
      READY_TIMEOUT_MS,
    )
    proc.once('exit', (code) =>
      reject(new Error(`gateway exited early with code ${code}`)),
    )
    createInterface({ input: proc.stdout! }).on('line', (line) => {
      lines.push(line)
      const match = /"msg":"listening","addr":"([^"]+)"/.exec(line)
      if (match) {
        clearTimeout(timer)
        resolve(match[1]!)
      }
    })
  })
}
