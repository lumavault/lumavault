import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLeases } from '#/fork/lease'
import {
  createForkManager,
  isPidAlive,
  spawnService,
  type StackDefinition,
} from '#/index'
import type { BrowserContext, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lumaflow-mgr-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('fork manager lifecycle and process-group teardown', () => {
  it('forks data folders independently and preserves pinned checkpoint save order', async () => {
    const stateDir = await makeTempDir()
    const events: string[] = []

    const stack: StackDefinition<{ dir: string }> = {
      dirs: ['gateway'],
      ports: ['portal', 'api'],
      async start(ctx) {
        ctx.addBeforeCheckpoint(() => {
          events.push('beforeCheckpoint')
        })
        ctx.addCleanup(() => {
          events.push('cleanup')
        })
        return {
          services: [
            {
              name: 'mock-api',
              async stop() {
                events.push('stopServices')
              },
            },
          ],
          handles: { dir: ctx.dirs.gateway! },
        }
      },
    }

    const manager = await createForkManager({
      stateDir,
      stack,
      installSignalHandlers: false,
    })

    try {
      await manager.initRootCheckpoint('root')
      const parent = await manager.fork('root')
      await writeFile(join(parent.handles.dir, 'shared.txt'), 'parent', 'utf8')

      const fakeContext = {
        async storageState() {
          events.push('captureBrowser')
          return {
            cookies: [],
            origins: [
              {
                origin: parent.origins.portal!,
                localStorage: [{ name: 'k', value: 'v' }],
              },
            ],
          }
        },
        pages() {
          return []
        },
        async close() {
          events.push('closeBrowser')
        },
      } as unknown as BrowserContext

      const fakePage = {
        url() {
          return `${parent.origins.portal}/home`
        },
      } as unknown as Page

      await manager.saveCheckpoint(parent, {
        id: 'after-parent',
        context: fakeContext,
        page: fakePage,
      })

      expect(events).toEqual([
        'beforeCheckpoint',
        'captureBrowser',
        'closeBrowser',
        'stopServices',
        'cleanup',
      ])

      const loaded = await manager.readCheckpoint('after-parent')
      expect(loaded.browserState?.currentUrl).toBe('{{origin:portal}}/home')
      expect(loaded.browserState?.storageState.origins[0]?.origin).toBe(
        '{{origin:portal}}',
      )

      const [forkA, forkB] = await Promise.all([
        manager.fork('after-parent', { leaseParent: true }),
        manager.fork('after-parent', { leaseParent: true }),
      ])

      expect(forkA.ports.portal).not.toBe(forkB.ports.portal)
      await writeFile(join(forkA.handles.dir, 'shared.txt'), 'branch-a', 'utf8')
      await writeFile(join(forkB.handles.dir, 'shared.txt'), 'branch-b', 'utf8')

      expect(
        await readFile(join(forkA.handles.dir, 'shared.txt'), 'utf8'),
      ).toBe('branch-a')
      expect(
        await readFile(join(forkB.handles.dir, 'shared.txt'), 'utf8'),
      ).toBe('branch-b')

      // Ref-counted parent lease remains held until both forks tear down.
      await manager.teardownBranch(forkA)
      const midLeases = await readLeases(stateDir)
      expect(midLeases.alive[0]?.checkpoints).toContain('after-parent')

      await manager.teardownBranch(forkB)
    } finally {
      await manager.close()
    }

    const finalLeases = await readLeases(stateDir)
    expect(finalLeases.alive).toEqual([])
  })

  it('stops detached child process groups cleanly with SIGTERM and SIGKILL fallback', async () => {
    const dir = await makeTempDir()
    const grandchildPidFile = join(dir, 'grandchild.pid')

    const service = spawnService(
      'sleeper',
      process.execPath,
      [
        '-e',
        `const { spawn } = require('node:child_process');
         const { writeFileSync } = require('node:fs');
         const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
         writeFileSync(${JSON.stringify(grandchildPidFile)}, String(child.pid));
         setInterval(() => {}, 1000);`,
      ],
      { stopTimeoutMs: 500 },
    )

    // Wait briefly for the child to record its grandchild PID.
    let grandchildPid = 0
    for (let i = 0; i < 40; i++) {
      try {
        grandchildPid = Number(
          (await readFile(grandchildPidFile, 'utf8')).trim(),
        )
        if (grandchildPid > 0) break
      } catch {
        await new Promise((r) => setTimeout(r, 50))
      }
    }

    expect(grandchildPid).toBeGreaterThan(0)
    expect(isPidAlive(grandchildPid)).toBe(true)

    await service.stop()
    expect(isPidAlive(service.child.pid!)).toBe(false)
    // stop() waits only for the group leader; the orphaned grandchild dies and is reaped by init a moment later.
    await expect
      .poll(() => isPidAlive(grandchildPid), { timeout: 2_000 })
      .toBe(false)
  })
})
