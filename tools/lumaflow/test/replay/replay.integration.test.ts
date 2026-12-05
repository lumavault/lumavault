import { spawn } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { branchesDir, leasesDir, pruneCheckpoints } from '#/fork/lease'
import {
  createLiveBrowserAdapter,
  createLiveSessionManager,
  defineFlowTree,
  dropDatabase,
  listManagedDatabases,
  openLiveSession,
  replayNodeFromParent,
  runFlowTree,
  type LiveBrowserHandle,
  type ReplayBrowserAdapter,
  type StackDefinition,
} from '#/index'
import pg from 'pg'
import { afterEach, describe, expect, it } from 'vitest'

const ADMIN_DB_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://lumavault:lumavault@localhost:5432/lumavault'

const tempDirs: string[] = []
const dbPrefixesToClean: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lumaflow-replay-int-'))
  tempDirs.push(dir)
  return dir
}

async function queryRows<T extends pg.QueryResultRow>(
  dbUrl: string,
  sql: string,
  params?: unknown[],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: dbUrl })
  await client.connect()
  try {
    const res = await client.query<T>(sql, params)
    return res.rows
  } finally {
    await client.end()
  }
}

afterEach(async () => {
  while (dbPrefixesToClean.length > 0) {
    const prefix = dbPrefixesToClean.pop()
    if (!prefix) continue
    const remaining = await listManagedDatabases(ADMIN_DB_URL, prefix).catch(
      () => [],
    )
    for (const db of remaining) {
      await dropDatabase(ADMIN_DB_URL, db).catch(() => {})
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

async function startReplayTestServer(
  port: number,
  stateFile: string,
  dbUrl: string,
): Promise<Server> {
  const server = createServer(async (req, res) => {
    const url = req.url ?? '/'
    const cookieHeader = req.headers.cookie ?? ''
    let diskValue = 'empty'
    try {
      diskValue = await readFile(stateFile, 'utf8')
    } catch {
      // State file has not been written yet.
    }

    if (url === '/setup') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': 'lf_session=owner-token; Path=/; SameSite=Lax',
      })
      res.end(`<!doctype html>
<html>
  <head><title>Setup</title></head>
  <body>
    <main>
      <h1>Setup Complete</h1>
      <button id="app-action" type="button">App Action</button>
      <p id="disk">${diskValue}</p>
    </main>
    <script>
      localStorage.setItem('lf_theme', 'dark');
      sessionStorage.setItem('lf_draft', 'draft-42');
    </script>
  </body>
</html>`)
      return
    }

    if (url === '/account') {
      const rows = await queryRows<{ label: string }>(
        dbUrl,
        'select label from items order by id',
      )
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html>
<html>
  <head><title>Account</title></head>
  <body>
    <main>
      <h1>Account Page</h1>
      <button id="account-btn" type="button">Account Button</button>
      <p id="cookie">${cookieHeader}</p>
      <p id="disk">${diskValue}</p>
      <p id="rows">${rows.map((r) => r.label).join(',')}</p>
      <p id="storage"></p>
    </main>
    <script>
      document.getElementById('storage').textContent =
        (localStorage.getItem('lf_theme') || 'missing') +
        '|' +
        (sessionStorage.getItem('lf_draft') || 'missing');
    </script>
  </body>
</html>`)
      return
    }

    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  return server
}

interface ReplayTestHandles {
  readonly portalUrl: string
  readonly dbUrl: string
  readonly stateFile: string
}

function createReplayTestStack(): StackDefinition<ReplayTestHandles> {
  return {
    adminDatabaseUrl: ADMIN_DB_URL,
    databases: [
      {
        name: 'main',
        async init(dbUrl) {
          await queryRows(
            dbUrl,
            'create table items (id serial primary key, label text not null)',
          )
          await queryRows(
            dbUrl,
            "insert into items (label) values ('root-row')",
          )
        },
      },
    ],
    dirs: ['blobs'],
    ports: ['portal'],
    origins(ports) {
      return { portal: `http://localhost:${ports.portal}` }
    },
    async start(ctx) {
      const port = ctx.ports.portal!
      const dbUrl = ctx.databases.main!.url
      const stateFile = join(ctx.dirs.blobs!, 'state.txt')
      const server = await startReplayTestServer(port, stateFile, dbUrl)
      return {
        services: [
          {
            name: 'replay-test-web',
            async stop() {
              await new Promise<void>((resolve) => {
                server.close(() => resolve())
              })
            },
          },
        ],
        handles: {
          portalUrl: ctx.origins.portal!,
          dbUrl,
          stateFile,
        },
      }
    },
  }
}

function createSpyBrowserAdapter(): {
  readonly adapter: ReplayBrowserAdapter
  readonly handles: LiveBrowserHandle[]
} {
  const inner = createLiveBrowserAdapter()
  const handles: LiveBrowserHandle[] = []
  return {
    handles,
    adapter: {
      async launchSession(opts) {
        const handle = await inner.launchSession(opts)
        handles.push(handle)
        return handle
      },
    },
  }
}

describe('live replay engine Postgres and Chromium integration', () => {
  it('supports instant jump, step replay with takeOver and closed-shadow HUD, error retention, concurrent isolation, lease protection, and cleanup', async () => {
    const stateDir = await makeTempDir()
    const testPrefix = `lf_r${process.pid % 1000}_`
    dbPrefixesToClean.push(testPrefix)

    const stack = createReplayTestStack()
    const stepOneDone = { resolve: () => {} }
    let stepOneGate = new Promise<void>((res) => {
      stepOneDone.resolve = res
    })
    const releaseStepOne = { resolve: () => {} }
    let stepOneRelease = new Promise<void>((res) => {
      releaseStepOne.resolve = res
    })
    let liveRunMode = false
    const executedChildSteps: string[] = []
    let hudVisibleDuringStep = false
    let buttonCountDuringStep = -1
    let ariaSnapshotDuringStep = ''

    const tree = defineFlowTree({
      stack,
      flows: [
        {
          id: 'parent',
          steps: [
            {
              name: 'seed browser, DB, disk, and passkey',
              async run({ page, branch, ensureVirtualAuthenticator }) {
                await ensureVirtualAuthenticator()
                await queryRows(
                  branch.handles.dbUrl,
                  "insert into items (label) values ('parent-row')",
                )
                await writeFile(branch.handles.stateFile, 'parent-disk', 'utf8')
                await page.goto(`${branch.handles.portalUrl}/setup`)
                await page.waitForSelector('h1')
                await page.evaluate(async () => {
                  const cred = await navigator.credentials.create({
                    publicKey: {
                      challenge: new Uint8Array(16),
                      rp: { name: 'LumaVault Test', id: 'localhost' },
                      user: {
                        id: new Uint8Array([1, 2, 3, 4]),
                        name: 'owner@test.local',
                        displayName: 'Owner',
                      },
                      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
                      authenticatorSelection: {
                        residentKey: 'required',
                        userVerification: 'required',
                      },
                    },
                  })
                  if (!cred) throw new Error('failed to create passkey')
                })
                await page.goto(`${branch.handles.portalUrl}/account`)
                await page.waitForSelector('#account-btn')
              },
            },
          ],
        },
        {
          id: 'child',
          parent: 'parent',
          steps: [
            {
              name: 'first replay step',
              async run({ page, branch, capture }) {
                executedChildSteps.push('first')
                await queryRows(
                  branch.handles.dbUrl,
                  "insert into items (label) values ('child-step-1')",
                )
                const cap = await capture('Mid Step')
                expect(cap.label).toBe('Mid Step')

                if (liveRunMode) {
                  // Closed shadow HUD must not pollute app role queries or aria snapshots.
                  buttonCountDuringStep = await page.getByRole('button').count()
                  ariaSnapshotDuringStep = JSON.stringify(
                    await page.ariaSnapshotJSON(),
                  )
                  hudVisibleDuringStep =
                    (await page
                      .locator('[data-lumaflow-replay-hud]')
                      .count()) === 1
                  stepOneDone.resolve()
                  await stepOneRelease
                }
              },
            },
            {
              name: 'second replay step',
              async run({ branch }) {
                executedChildSteps.push('second')
                await queryRows(
                  branch.handles.dbUrl,
                  "insert into items (label) values ('child-step-2')",
                )
              },
            },
            {
              name: 'third replay step',
              async run({ branch }) {
                executedChildSteps.push('third')
                await writeFile(
                  branch.handles.stateFile,
                  'child-step-3',
                  'utf8',
                )
              },
            },
          ],
        },
        {
          id: 'fail-child',
          parent: 'parent',
          steps: [
            {
              name: 'broken step',
              run() {
                throw new Error('intentional replay failure')
              },
            },
            {
              name: 'skipped after failure',
              run() {},
            },
          ],
        },
      ],
    })

    const runResult = await runFlowTree(tree, {
      stateDir,
      runId: 'replay-int-1',
      filter: 'child',
      dbPrefix: testPrefix,
      installSignalHandlers: false,
      browserContextOptions: { viewport: { width: 900, height: 700 } },
    })
    expect(runResult.manifest.status).toBe('passed')
    const parentCheckpointId = runResult.manifest.nodes.parent!.checkpointId!

    // Scenario 1: Instant jump restores URL, cookies, storage, Postgres, disk, and passkey across a new tab.
    const jumpSpy = createSpyBrowserAdapter()
    const jumpSession = await openLiveSession({
      stack,
      stateDir,
      nodeId: 'parent',
      dbPrefix: testPrefix,
      browserAdapter: jumpSpy.adapter,
    })

    const jumpHandle = jumpSpy.handles[0]!
    expect(jumpSession.getState().status).toBe('ready')
    expect(jumpHandle.page.url()).toBe(`${jumpSession.portalUrl}/account`)
    expect(await jumpHandle.page.locator('#cookie').textContent()).toContain(
      'lf_session=owner-token',
    )
    expect(await jumpHandle.page.locator('#storage').textContent()).toBe(
      'dark|draft-42',
    )
    expect(await jumpHandle.page.locator('#disk').textContent()).toBe(
      'parent-disk',
    )
    expect(await jumpHandle.page.locator('#rows').textContent()).toBe(
      'root-row,parent-row',
    )

    const secondTab = await jumpHandle.context.newPage()
    await secondTab.goto(`${jumpSession.portalUrl}/account`)
    await expect
      .poll(async () => {
        return secondTab.evaluate(async () => {
          try {
            const assertion = await navigator.credentials.get({
              publicKey: {
                challenge: new Uint8Array(16),
                rpId: 'localhost',
                userVerification: 'required',
              },
            })
            return Boolean(assertion)
          } catch {
            return false
          }
        })
      })
      .toBe(true)

    const credsAfterAssertion = await jumpHandle.authenticator?.getCredentials()
    expect(credsAfterAssertion?.length).toBe(1)
    expect((credsAfterAssertion?.[0]?.signCount ?? 0) >= 1).toBe(true)

    await jumpSession.stop()

    // Scenario 2: Step replay with slowMo, closed-shadow HUD isolation, and between-step takeOver().
    liveRunMode = true
    executedChildSteps.length = 0
    stepOneGate = new Promise<void>((res) => {
      stepOneDone.resolve = res
    })
    stepOneRelease = new Promise<void>((res) => {
      releaseStepOne.resolve = res
    })

    const stepSpy = createSpyBrowserAdapter()
    const stepSession = await replayNodeFromParent({
      tree,
      nodeId: 'child',
      checkpointId: parentCheckpointId,
      stateDir,
      slowMoMs: 120,
      dbPrefix: testPrefix,
      browserAdapter: stepSpy.adapter,
    })

    await stepOneGate
    expect(hudVisibleDuringStep).toBe(true)
    expect(buttonCountDuringStep).toBe(1)
    expect(ariaSnapshotDuringStep).not.toContain('Take over')

    expect(stepSession.takeOver()).toBe(true)
    releaseStepOne.resolve()

    const handedOverState = await stepSession.waitUntilReady()
    expect(handedOverState.status).toBe('handed-over')
    expect(executedChildSteps).toEqual(['first'])
    expect(
      handedOverState.completedSteps.map((s) => [s.name, s.status]),
    ).toEqual([
      ['first replay step', 'passed'],
      ['second replay step', 'skipped'],
      ['third replay step', 'skipped'],
    ])

    const stepHandle = stepSpy.handles[0]!
    expect(
      await stepHandle.page.locator('[data-lumaflow-replay-hud]').count(),
    ).toBe(0)
    const rowsAfterTakeOver = await queryRows<{ label: string }>(
      stepSession.branch.handles.dbUrl,
      'select label from items order by id',
    )
    expect(rowsAfterTakeOver.map((r) => r.label)).toEqual([
      'root-row',
      'parent-row',
      'child-step-1',
    ])

    // Closing the last Chromium page simulates macOS window close and tears down automatically.
    await stepHandle.page.close()
    const closedFromWindow = await stepSession.waitUntilClosed()
    expect(closedFromWindow.status).toBe('stopped')

    // Scenario 2b: Manual step-through pauses between named steps with isolated HUD and completes via playRest().
    liveRunMode = false
    executedChildSteps.length = 0
    const manualSpy = createSpyBrowserAdapter()
    const manualSession = await replayNodeFromParent({
      tree,
      nodeId: 'child',
      checkpointId: parentCheckpointId,
      stateDir,
      slowMoMs: 0,
      manual: true,
      dbPrefix: testPrefix,
      browserAdapter: manualSpy.adapter,
    })

    const manualHandle = manualSpy.handles[0]!
    expect(manualSession.getState().status).toBe('paused')
    expect(manualSession.getState().nextStep).toBe('first replay step')
    await expect
      .poll(() =>
        manualHandle.page.locator('[data-lumaflow-replay-hud]').count(),
      )
      .toBe(1)
    // Closed-shadow HUD buttons must stay invisible to app role queries while paused.
    expect(await manualHandle.page.getByRole('button').count()).toBe(1)
    expect(executedChildSteps).toEqual([])

    expect(manualSession.nextStep()).toBe(true)
    await expect.poll(() => manualSession.getState().status).toBe('paused')
    expect(manualSession.getState().nextStep).toBe('second replay step')
    expect(executedChildSteps).toEqual(['first'])

    expect(manualSession.playRest()).toBe(true)
    const manualReady = await manualSession.waitUntilReady()
    expect(manualReady.status).toBe('ready')
    expect(executedChildSteps).toEqual(['first', 'second', 'third'])
    expect(
      await manualHandle.page.locator('[data-lumaflow-replay-hud]').count(),
    ).toBe(0)
    await manualSession.stop()

    // Scenario 3: Step failure keeps browser and branch open in error state until stop().
    const errorSpy = createSpyBrowserAdapter()
    const errorSession = await replayNodeFromParent({
      tree,
      nodeId: 'fail-child',
      checkpointId: parentCheckpointId,
      stateDir,
      slowMoMs: 50,
      dbPrefix: testPrefix,
      browserAdapter: errorSpy.adapter,
    })
    const errReady = await errorSession.waitUntilReady()
    expect(errReady.status).toBe('error')
    expect(errReady.error).toContain('intentional replay failure')
    expect(
      await errorSpy.handles[0]!.page.locator(
        '[data-lumaflow-replay-hud]',
      ).count(),
    ).toBe(0)
    expect(
      await queryRows<{ label: string }>(
        errorSession.branch.handles.dbUrl,
        'select label from items order by id',
      ),
    ).toHaveLength(2)
    await errorSession.stop()

    // Scenario 4: Two concurrent live sessions with isolated cookies and DBs, lease protection, and cleanup.
    const managerSpy = createSpyBrowserAdapter()
    const sessionManager = await createLiveSessionManager({
      stack,
      stateDir,
      dbPrefix: testPrefix,
      browserAdapter: managerSpy.adapter,
    })

    const liveA = await sessionManager.openJumpSession({
      checkpointId: parentCheckpointId,
    })
    const liveB = await sessionManager.openJumpSession({
      checkpointId: parentCheckpointId,
    })
    expect(liveA.portalUrl).not.toBe(liveB.portalUrl)

    const handleA = managerSpy.handles[0]!
    const handleB = managerSpy.handles[1]!
    await handleA.context.addCookies([
      {
        name: 'session_marker',
        value: 'only-a',
        url: liveA.portalUrl!,
      },
    ])
    await handleB.context.addCookies([
      {
        name: 'session_marker',
        value: 'only-b',
        url: liveB.portalUrl!,
      },
    ])
    await handleA.page.reload()
    await handleB.page.reload()
    expect(await handleA.page.locator('#cookie').textContent()).toContain(
      'session_marker=only-a',
    )
    expect(await handleA.page.locator('#cookie').textContent()).not.toContain(
      'only-b',
    )
    expect(await handleB.page.locator('#cookie').textContent()).toContain(
      'session_marker=only-b',
    )

    await queryRows(
      liveA.branch.handles.dbUrl,
      "insert into items (label) values ('branch-a-only')",
    )
    const rowsB = await queryRows<{ label: string }>(
      liveB.branch.handles.dbUrl,
      'select label from items order by id',
    )
    expect(rowsB.map((r) => r.label)).not.toContain('branch-a-only')

    // Prune checkpoints while live sessions hold parentCheckpointId leases.
    const pruneWhileLeased = await pruneCheckpoints({
      stateDir,
      adminDatabaseUrl: ADMIN_DB_URL,
      keepCheckpointIds: new Set(),
    })
    expect(pruneWhileLeased.skippedLeasedCheckpoints).toContain(
      parentCheckpointId,
    )

    await handleA.page.close()
    await liveA.waitUntilClosed()
    await sessionManager.close()

    expect(await readdir(leasesDir(stateDir))).toEqual([])
    expect(await readdir(branchesDir(stateDir))).toEqual([])

    await pruneCheckpoints({
      stateDir,
      adminDatabaseUrl: ADMIN_DB_URL,
      keepCheckpointIds: new Set(),
    })
    expect(await listManagedDatabases(ADMIN_DB_URL, testPrefix)).toEqual([])
  }, 90_000)

  it('renders and clicks the Take over HUD without __name errors under cli.mjs / tsx and handles strict CSP', async () => {
    const stateDir = await makeTempDir()
    const packageRoot = resolve(import.meta.dirname, '..', '..')
    const cliPath = join(packageRoot, 'src', 'cli.mjs')
    const indexTsPath = join(packageRoot, 'src', 'index.ts')
    const entryPath = join(stateDir, 'hud-cli-flows.ts')

    await writeFile(
      entryPath,
      `import { createServer } from 'node:http'
import { defineFlowTree } from ${JSON.stringify(indexTsPath)}

export default defineFlowTree({
  stack: {
    ports: ['portal'],
    origins(ports) {
      return { portal: 'http://localhost:' + ports.portal }
    },
    async start(ctx) {
      const server = createServer((req, res) => {
        if (req.url === '/csp') {
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'content-security-policy': "style-src 'self'",
          })
          res.end('<!doctype html><html><body><h1>Strict CSP</h1><button type="button">App</button></body></html>')
          return
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<!doctype html><html><body><h1>CLI HUD Page</h1><button type="button">App</button></body></html>')
      })
      await new Promise<void>((resolveListen, rejectListen) => {
        server.once('error', rejectListen)
        server.listen(ctx.ports.portal!, '127.0.0.1', () => {
          server.removeListener('error', rejectListen)
          resolveListen()
        })
      })
      return {
        services: [
          {
            name: 'hud-web',
            stop: () => new Promise<void>((resolveClose) => { server.close(() => resolveClose()) }),
          },
        ],
        handles: { portalUrl: ctx.origins.portal! },
      }
    },
  },
  flows: [
    {
      id: 'parent',
      steps: [
        {
          name: 'open page',
          async run({ page, branch }) {
            await page.goto(branch.handles.portalUrl + '/account')
            await page.waitForSelector('h1')
          },
        },
      ],
    },
    {
      id: 'child',
      parent: 'parent',
      steps: [
        {
          name: 'verify and click hud',
          async run({ page }) {
            const pageErrors: string[] = []
            page.on('pageerror', (err) => {
              pageErrors.push(err.message)
              console.error('HUD_PAGEERROR:' + err.message)
            })
            let hudCount = 0
            for (let i = 0; i < 40; i++) {
              hudCount = await page.locator('[data-lumaflow-replay-hud]').count()
              if (hudCount === 1) break
              await new Promise((r) => setTimeout(r, 50))
            }
            if (hudCount !== 1) {
              throw new Error('expected HUD count 1, got ' + hudCount)
            }
            const ownKeys = await page.evaluate('Object.getOwnPropertyNames(window)') as string[]
            if (ownKeys.includes('__name') || ownKeys.includes('__lumaflowReplayHudSync')) {
              throw new Error('unexpected global pollution: ' + ownKeys.join(','))
            }
            const box = await page.locator('[data-lumaflow-replay-hud]').boundingBox()
            if (!box || box.width < 50 || box.height < 15) {
              throw new Error('invalid HUD bounding box: ' + JSON.stringify(box))
            }
            if (pageErrors.length > 0) {
              throw new Error('unexpected pageerrors: ' + pageErrors.join('; '))
            }
            console.log('HUD_MOUNTED_CLEANLY')
            await page.mouse.click(box.x + box.width - 28, box.y + box.height / 2)
            await new Promise((r) => setTimeout(r, 250))
          },
        },
        {
          name: 'skipped after hud click',
          run() {
            console.log('STEP2_EXECUTED_UNEXPECTEDLY')
          },
        },
      ],
    },
  ],
})
`,
      'utf8',
    )

    const runCliChild = (
      args: readonly string[],
      onStdoutLine?: (text: string, child: ReturnType<typeof spawn>) => void,
    ) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>(
        (resolveProc, rejectProc) => {
          const child = spawn(process.execPath, [cliPath, ...args], {
            cwd: packageRoot,
            env: { ...process.env, LUMAFLOW_HEADLESS: '1' },
            stdio: ['pipe', 'pipe', 'pipe'],
          })
          let stdout = ''
          let stderr = ''
          child.stdout?.on('data', (chunk: Buffer) => {
            stdout += chunk.toString('utf8')
            onStdoutLine?.(stdout, child)
          })
          child.stderr?.on('data', (chunk: Buffer) => {
            stderr += chunk.toString('utf8')
          })
          child.once('error', rejectProc)
          child.once('exit', (code) => {
            resolveProc({ code, stdout, stderr })
          })
        },
      )

    const runRes = await runCliChild([
      'run',
      entryPath,
      '--filter',
      'parent',
      '--state-dir',
      stateDir,
    ])
    expect(runRes.code, runRes.stderr).toBe(0)

    let quitSent = false
    const replayRes = await runCliChild(
      [
        'replay',
        entryPath,
        'child',
        '--mode',
        'step',
        '--slow-mo',
        '0',
        '--state-dir',
        stateDir,
      ],
      (out, child) => {
        if (
          !quitSent &&
          out.includes('lumaflow: handed over to browser for manual control')
        ) {
          quitSent = true
          child.stdin?.write('q\n')
        }
      },
    )

    expect(replayRes.code, replayRes.stderr).toBe(0)
    expect(replayRes.stderr).not.toContain('HUD_PAGEERROR')
    expect(replayRes.stderr).not.toContain('__name')
    expect(replayRes.stdout).toContain('HUD_MOUNTED_CLEANLY')
    expect(replayRes.stdout).toContain(
      'lumaflow: handed over to browser for manual control',
    )
    expect(replayRes.stdout).not.toContain('STEP2_EXECUTED_UNEXPECTEDLY')
    expect(await readdir(leasesDir(stateDir))).toEqual([])
    expect(await readdir(branchesDir(stateDir))).toEqual([])

    // Also verify strict CSP (style-src 'self') never causes pageerrors and HUD mounts + clears cleanly.
    const cspErrors: string[] = []
    let cspHudCountDuringStep = 0
    const cspTree = defineFlowTree({
      stack: {
        ports: ['portal'],
        origins: (ports) => ({ portal: `http://localhost:${ports.portal}` }),
        async start(ctx) {
          const server = createServer((_req, res) => {
            res.writeHead(200, {
              'content-type': 'text/html; charset=utf-8',
              'content-security-policy': "style-src 'self'",
            })
            res.end(
              '<!doctype html><html><body><h1>Strict CSP</h1></body></html>',
            )
          })
          await new Promise<void>((resListen, rejListen) => {
            server.once('error', rejListen)
            server.listen(ctx.ports.portal!, '127.0.0.1', () => {
              server.removeListener('error', rejListen)
              resListen()
            })
          })
          return {
            services: [
              {
                name: 'csp-web',
                stop: () =>
                  new Promise<void>((resClose) => {
                    server.close(() => resClose())
                  }),
              },
            ],
            handles: { portalUrl: ctx.origins.portal! },
          }
        },
      },
      flows: [
        {
          id: 'csp-node',
          steps: [
            {
              name: 'check csp hud',
              async run({ page, branch }) {
                page.on('pageerror', (err) => cspErrors.push(err.message))
                await page.goto(`${branch.handles.portalUrl}/csp`)
                await expect
                  .poll(() =>
                    page.locator('[data-lumaflow-replay-hud]').count(),
                  )
                  .toBe(1)
                cspHudCountDuringStep = await page
                  .locator('[data-lumaflow-replay-hud]')
                  .count()
              },
            },
          ],
        },
      ],
    })

    const cspInit = await (
      await import('#/index')
    ).createForkManager({
      stateDir,
      stack: cspTree.stack!,
      leaseKind: 'session',
      sweepOnStart: false,
      installSignalHandlers: false,
    })
    const cspRoot = await cspInit.initRootCheckpoint('csp-root')
    await cspInit.close()

    const cspSpy = createSpyBrowserAdapter()
    const cspSession = await replayNodeFromParent({
      tree: cspTree,
      nodeId: 'csp-node',
      checkpointId: cspRoot.id,
      stateDir,
      slowMoMs: 0,
      browserAdapter: cspSpy.adapter,
    })
    const cspReady = await cspSession.waitUntilReady()
    expect(cspReady.status).toBe('ready')
    expect(cspHudCountDuringStep).toBe(1)
    expect(cspErrors).toEqual([])
    expect(
      await cspSpy.handles[0]!.page.locator(
        '[data-lumaflow-replay-hud]',
      ).count(),
    ).toBe(0)
    await cspSession.stop()
    expect(await readdir(leasesDir(stateDir))).toEqual([])
    expect(await readdir(branchesDir(stateDir))).toEqual([])
  }, 60_000)
})
