import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCheckpoint } from '#/fork/checkpoint'
import {
  defineFlowTree,
  listCheckpointManifests,
  runFlowTree,
  type StackDefinition,
} from '#/index'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lumaflow-pw-int-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

function hasPngSignature(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  )
}

function hasZipSignature(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b
}

async function startTestServer(
  port: number,
  stateFile: string,
): Promise<Server> {
  const server = createServer(async (req, res) => {
    const url = req.url ?? '/'
    let note = 'empty'
    try {
      note = await readFile(stateFile, 'utf8')
    } catch {
      // State file has not been written yet.
    }

    if (url === '/sign-in') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'set-cookie': 'lf_session=owner-token; Path=/; SameSite=Lax',
      })
      res.end(`<!doctype html>
<html>
  <head><title>Sign In</title></head>
  <body>
    <main>
      <h1>Sign In Complete</h1>
      <p id="note">${note}</p>
      <a href="/dashboard">Go to dashboard</a>
    </main>
    <script>
      localStorage.setItem('lf_theme', 'dark');
      sessionStorage.setItem('lf_draft', 'draft-42');
    </script>
  </body>
</html>`)
      return
    }

    if (url === '/dashboard') {
      const cookie = req.headers.cookie ?? ''
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html>
<html>
  <head><title>Dashboard</title></head>
  <body style="margin:0">
    <main>
      <h1>Owner Dashboard</h1>
      <p id="cookie">${cookie}</p>
      <p id="note">${note}</p>
      <p id="storage"></p>
      <div style="height: 2200px; background: linear-gradient(#224, #448);">Tall Content</div>
    </main>
    <script>
      const theme = localStorage.getItem('lf_theme') || 'missing';
      const draft = sessionStorage.getItem('lf_draft') || 'missing';
      document.getElementById('storage').textContent = theme + '|' + draft;
    </script>
  </body>
</html>`)
      return
    }

    if (url === '/error') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(`<!doctype html>
<html>
  <head><title>Error Screen</title></head>
  <body>
    <main>
      <h1>Unexpected Error</h1>
      <p role="alert">Something went wrong on this branch</p>
    </main>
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

function createLocalWebStack(): StackDefinition<{
  readonly webUrl: string
  readonly stateFile: string
}> {
  return {
    ports: ['web'],
    dirs: ['app'],
    async start(ctx) {
      const port = ctx.ports.web!
      const stateFile = join(ctx.dirs.app!, 'state.txt')
      const server = await startTestServer(port, stateFile)
      return {
        services: [
          {
            name: 'test-web',
            async stop() {
              await new Promise<void>((resolve) => {
                server.close(() => resolve())
              })
            },
          },
        ],
        handles: {
          webUrl: ctx.origins.web!,
          stateFile,
        },
      }
    },
  }
}

describe('flow runner Playwright Chromium integration', () => {
  it('runs a branching tree in Chromium with real screenshots, a11y snapshots, traces, checkpoints, failure isolation, and target filtering', async () => {
    const stateDir = await makeTempDir()
    const ranNodes: string[] = []
    let rootPort = 0
    let siblingPassPort = 0

    const tree = defineFlowTree({
      stack: createLocalWebStack(),
      flows: [
        {
          id: 'root',
          title: 'Sign in and reach dashboard',
          steps: [
            {
              name: 'sign in and capture mid-flow',
              async run({ page, branch, capture, ensureVirtualAuthenticator }) {
                ranNodes.push('root')
                rootPort = branch.ports.web!
                await ensureVirtualAuthenticator()
                await writeFile(branch.handles.stateFile, 'root-seeded', 'utf8')
                await page.goto(`${branch.handles.webUrl}/sign-in`)
                await page.waitForSelector('h1')
                await capture('After Sign In')
              },
            },
            {
              name: 'navigate to dashboard',
              async run({ page }) {
                await page
                  .getByRole('link', { name: 'Go to dashboard' })
                  .click()
                await page.waitForURL('**/dashboard')
              },
            },
          ],
        },
        {
          id: 'sibling-pass',
          parent: 'root',
          steps: [
            {
              name: 'verify inherited browser and disk state on fresh port',
              async run({ page, branch }) {
                ranNodes.push('sibling-pass')
                siblingPassPort = branch.ports.web!
                expect(siblingPassPort).not.toBe(rootPort)
                expect(page.url()).toBe(`${branch.handles.webUrl}/dashboard`)

                const heading = await page.locator('h1').textContent()
                expect(heading).toBe('Owner Dashboard')

                const cookieText = await page.locator('#cookie').textContent()
                expect(cookieText).toContain('lf_session=owner-token')

                const storageText = await page.locator('#storage').textContent()
                expect(storageText).toBe('dark|draft-42')

                const noteText = await page.locator('#note').textContent()
                expect(noteText).toBe('root-seeded')

                await writeFile(
                  branch.handles.stateFile,
                  'sibling-pass-mutated',
                  'utf8',
                )
              },
            },
          ],
        },
        {
          id: 'sibling-fail',
          parent: 'root',
          steps: [
            {
              name: 'open error screen and fail assertion',
              async run({ page, branch }) {
                ranNodes.push('sibling-fail')
                await page.goto(`${branch.handles.webUrl}/error`)
                const heading = await page.locator('h1').textContent()
                if (heading !== 'Expected Success Heading') {
                  throw new Error(`unexpected heading: ${heading}`)
                }
              },
            },
          ],
        },
        {
          id: 'skipped-child',
          parent: 'sibling-fail',
          steps: [
            {
              name: 'should never run',
              run() {
                ranNodes.push('skipped-child')
              },
            },
          ],
        },
      ],
    })

    // Full branching run with one failing branch and one passing sibling.
    const firstRun = await runFlowTree(tree, {
      stateDir,
      runId: 'pw-run-1',
      concurrency: 2,
      installSignalHandlers: false,
      browserContextOptions: { viewport: { width: 800, height: 600 } },
    })

    expect(firstRun.manifest.status).toBe('failed')
    expect(ranNodes).not.toContain('skipped-child')

    const rootNode = firstRun.manifest.nodes.root!
    const passNode = firstRun.manifest.nodes['sibling-pass']!
    const failNode = firstRun.manifest.nodes['sibling-fail']!
    const skippedNode = firstRun.manifest.nodes['skipped-child']!

    expect(rootNode.status).toBe('passed')
    expect(rootNode.checkpointId).toBeTruthy()
    expect(rootNode.captures).toHaveLength(1)

    // Verify saved checkpoint dehydrated the branch origin and captured authenticator state.
    const loadedRootCheckpoint = await readCheckpoint(
      stateDir,
      rootNode.checkpointId!,
    )
    expect(loadedRootCheckpoint.browserState?.currentUrl).toBe(
      '{{origin:web}}/dashboard',
    )
    expect(loadedRootCheckpoint.browserState?.authenticator).toEqual({
      credentials: [],
    })

    // Verify real PNG, a11y JSON, and trace ZIP bytes for root, pass, and fail nodes.
    for (const node of [rootNode, passNode, failNode]) {
      const viewportPng = await readFile(
        join(firstRun.runDir, node.artifacts.viewportScreenshot!),
      )
      const fullPagePng = await readFile(
        join(firstRun.runDir, node.artifacts.fullPageScreenshot!),
      )
      const a11yRaw = await readFile(
        join(firstRun.runDir, node.artifacts.a11ySnapshot!),
        'utf8',
      )
      const traceZip = await readFile(
        join(firstRun.runDir, node.artifacts.trace!),
      )

      expect(hasPngSignature(viewportPng)).toBe(true)
      expect(hasPngSignature(fullPagePng)).toBe(true)
      expect(hasZipSignature(traceZip)).toBe(true)
      expect(() => JSON.parse(a11yRaw)).not.toThrow()
    }

    // Tall dashboard full-page capture differs from viewport capture and a11y captures heading text.
    const passViewport = await readFile(
      join(firstRun.runDir, passNode.artifacts.viewportScreenshot!),
    )
    const passFullPage = await readFile(
      join(firstRun.runDir, passNode.artifacts.fullPageScreenshot!),
    )
    expect(passFullPage.equals(passViewport)).toBe(false)
    const passA11y = await readFile(
      join(firstRun.runDir, passNode.artifacts.a11ySnapshot!),
      'utf8',
    )
    expect(passA11y).toContain('Owner Dashboard')

    // Mid-flow capture wrote real PNG and ARIA snapshot.
    const midViewport = await readFile(
      join(firstRun.runDir, rootNode.captures[0]!.viewportScreenshot),
    )
    const midA11y = await readFile(
      join(firstRun.runDir, rootNode.captures[0]!.a11ySnapshot),
      'utf8',
    )
    expect(hasPngSignature(midViewport)).toBe(true)
    expect(midA11y).toContain('Sign In Complete')

    // Failed node has no checkpoint, records its error and failure a11y snapshot, and skips descendants.
    expect(failNode.status).toBe('failed')
    expect(failNode.checkpointId).toBeNull()
    expect(failNode.error).toContain('Unexpected Error')
    const failA11y = await readFile(
      join(firstRun.runDir, failNode.artifacts.a11ySnapshot!),
      'utf8',
    )
    expect(failA11y).toContain('Something went wrong on this branch')

    expect(skippedNode.status).toBe('skipped')
    expect(skippedNode.checkpointId).toBeNull()

    // Filtered run executes only root -> sibling-pass, passes, and prunes run 1's checkpoints.
    ranNodes.length = 0
    const filteredRun = await runFlowTree(tree, {
      stateDir,
      runId: 'pw-run-2',
      filter: 'sibling-pass',
      installSignalHandlers: false,
      browserContextOptions: { viewport: { width: 800, height: 600 } },
    })

    expect(filteredRun.manifest.status).toBe('passed')
    expect(filteredRun.manifest.nodeOrder).toEqual(['root', 'sibling-pass'])
    expect(ranNodes).toEqual(['root', 'sibling-pass'])
    expect(filteredRun.pruneResult?.prunedCheckpoints).toContain(
      rootNode.checkpointId,
    )

    const remainingIds = (await listCheckpointManifests(stateDir)).map(
      (m) => m.id,
    )
    expect(remainingIds).not.toContain(rootNode.checkpointId)
    expect(remainingIds).toContain(
      filteredRun.manifest.nodes['sibling-pass']!.checkpointId,
    )
  }, 60_000)
})
