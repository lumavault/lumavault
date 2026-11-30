import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
                await writeFile(
                  branch.handles.stateFile,
                  'parent-disk',
                  'utf8',
                )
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
      await errorSpy.handles[0]!.page.locator('[data-lumaflow-replay-hud]').count(),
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
})
