import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { branchesDir, leasesDir } from '#/fork/lease'
import {
  createLiveBrowserAdapter,
  defineFlowTree,
  runFlowTree,
  startViewerServer,
  type LiveBrowserHandle,
  type ReplayBrowserAdapter,
  type StackDefinition,
} from '#/index'
import { chromium } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lumaflow-viewer-int-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

async function startLocalTestApp(port: number): Promise<Server> {
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url === '/setup') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(
        '<!doctype html><html><head><title>Setup</title></head><body><h1>Setup Page</h1><a href="/dashboard">Dashboard</a></body></html>',
      )
      return
    }
    if (url === '/dashboard') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(
        '<!doctype html><html><head><title>Dashboard</title></head><body><h1>Owner Dashboard</h1></body></html>',
      )
      return
    }
    if (url === '/child-1') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(
        '<!doctype html><html><head><title>Child 1</title></head><body><h1>Child Step 1</h1></body></html>',
      )
      return
    }
    if (url === '/error') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(
        '<!doctype html><html><head><title>Error Screen</title></head><body><h1>Broken Screen</h1><p role="alert">Branch failure message</p></body></html>',
      )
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

function createZeroDbStack(): StackDefinition<{ readonly portalUrl: string }> {
  return {
    ports: ['portal'],
    origins(ports) {
      return { portal: `http://localhost:${ports.portal}` }
    },
    async start(ctx) {
      const server = await startLocalTestApp(ctx.ports.portal!)
      return {
        services: [
          {
            name: 'viewer-test-web',
            stop: () =>
              new Promise<void>((resolve) => {
                server.close(() => resolve())
              }),
          },
        ],
        handles: { portalUrl: ctx.origins.portal! },
      }
    },
  }
}

function createSpyAdapter(): {
  readonly adapter: ReplayBrowserAdapter
  readonly handles: LiveBrowserHandle[]
  readonly launchSlowMos: Array<number | undefined>
} {
  const inner = createLiveBrowserAdapter({ headless: true })
  const handles: LiveBrowserHandle[] = []
  const launchSlowMos: Array<number | undefined> = []
  return {
    handles,
    launchSlowMos,
    adapter: {
      async launchSession(opts) {
        launchSlowMos.push(opts.slowMoMs)
        const handle = await inner.launchSession(opts)
        handles.push(handle)
        return handle
      },
    },
  }
}

describe('contact-sheet viewer Chromium E2E integration', () => {
  it('renders contact sheet, enforces node/capture capabilities, runs step takeover and jump close over SSE, and cleans up leases', async () => {
    const stateDir = await makeTempDir()
    let gateLiveStep1 = false
    let step2RanDuringLive = false
    let resolveStep1Reached!: () => void
    const step1Reached = new Promise<void>((resolve) => {
      resolveStep1Reached = resolve
    })
    let resolveStep1Release!: () => void
    const step1Release = new Promise<void>((resolve) => {
      resolveStep1Release = resolve
    })

    const tree = defineFlowTree({
      stack: createZeroDbStack(),
      flows: [
        {
          id: 'parent',
          title: 'Parent Setup Flow',
          steps: [
            {
              name: 'open setup and capture mid-flow',
              async run({ page, branch, capture }) {
                await page.goto(`${branch.handles.portalUrl}/setup`)
                await page.waitForSelector('h1')
                await capture('Mid Flow')
                await page.goto(`${branch.handles.portalUrl}/dashboard`)
                await page.waitForSelector('h1')
              },
            },
          ],
        },
        {
          id: 'child',
          parent: 'parent',
          title: 'Child Multi-Step Flow',
          steps: [
            {
              name: 'visit child step 1',
              async run({ page, branch }) {
                await page.goto(`${branch.handles.portalUrl}/child-1`)
                await page.waitForSelector('h1')
                if (gateLiveStep1) {
                  resolveStep1Reached()
                  await step1Release
                }
              },
            },
            {
              name: 'child step 2',
              run() {
                if (gateLiveStep1) {
                  step2RanDuringLive = true
                }
              },
            },
          ],
        },
        {
          id: 'fail-child',
          parent: 'parent',
          title: 'Failing Child Flow',
          steps: [
            {
              name: 'fail on error page',
              async run({ page, branch }) {
                await page.goto(`${branch.handles.portalUrl}/error`)
                await page.waitForSelector('h1')
                throw new Error('intentional viewer failure')
              },
            },
          ],
        },
        {
          id: 'skipped-child',
          parent: 'fail-child',
          title: 'Skipped Grandchild',
          steps: [
            {
              name: 'never runs',
              run() {},
            },
          ],
        },
      ],
    })

    const runResult = await runFlowTree(tree, {
      stateDir,
      runId: 'viewer-int-1',
      concurrency: 2,
      installSignalHandlers: false,
      browserContextOptions: { viewport: { width: 800, height: 600 } },
    })
    expect(runResult.manifest.status).toBe('failed')

    gateLiveStep1 = true
    const spy = createSpyAdapter()
    const traceLaunches: string[] = []
    const viewerServer = await startViewerServer({
      tree,
      stateDir,
      port: 0,
      browserAdapter: spy.adapter,
      traceLauncher(tracePath) {
        traceLaunches.push(tracePath)
        return {
          pid: 12345,
          stop() {},
          onExit() {
            return () => {}
          },
        }
      },
    })

    const uiBrowser = await chromium.launch({ headless: true })
    const pageErrors: string[] = []

    try {
      const uiPage = await uiBrowser.newPage({
        viewport: { width: 1280, height: 720 },
      })
      uiPage.on('pageerror', (err) => pageErrors.push(err.message))
      await uiPage.goto(viewerServer.url)

      await uiPage.getByText('Live SSE Connected').waitFor()
      await uiPage.locator('#run-summary').getByText('2 passed').waitFor()
      await uiPage.locator('#run-summary').getByText('1 failed').waitFor()
      await uiPage.locator('#run-summary').getByText('1 skipped').waitFor()

      // Verify independent 3-pane scroll styles on desktop viewports.
      const scrollStyles = await uiPage.evaluate(() => {
        const bodyStyle = getComputedStyle(document.body)
        const treeStyle = getComputedStyle(
          document.getElementById('flow-tree-list')!,
        )
        const detailStyle = getComputedStyle(
          document.getElementById('node-detail-content')!,
        )
        const sessionsStyle = getComputedStyle(
          document.getElementById('sessions-list')!,
        )
        return {
          bodyOverflowY: bodyStyle.overflowY,
          treeOverflowY: treeStyle.overflowY,
          detailOverflowY: detailStyle.overflowY,
          sessionsOverflowY: sessionsStyle.overflowY,
        }
      })
      expect(scrollStyles).toEqual({
        bodyOverflowY: 'hidden',
        treeOverflowY: 'auto',
        detailOverflowY: 'auto',
        sessionsOverflowY: 'auto',
      })

      // Scrolling the left flow tree must not move the center detail pane or outer window.
      await uiPage.setViewportSize({ width: 1280, height: 420 })
      const scrollIsolation = await uiPage.evaluate(() => {
        const tree = document.getElementById('flow-tree-list')!
        const detail = document.getElementById('node-detail-content')!
        tree.scrollTop = 120
        return {
          treeScrollable: tree.scrollHeight > tree.clientHeight,
          treeScrollTop: tree.scrollTop,
          detailScrollTop: detail.scrollTop,
          windowScrollY: window.scrollY,
        }
      })
      expect(scrollIsolation.treeScrollable).toBe(true)
      expect(scrollIsolation.treeScrollTop).toBeGreaterThan(0)
      expect(scrollIsolation.detailScrollTop).toBe(0)
      expect(scrollIsolation.windowScrollY).toBe(0)

      // Narrow viewports fall back to stacked single-page scrolling.
      await uiPage.setViewportSize({ width: 900, height: 600 })
      const narrowStyles = await uiPage.evaluate(() => ({
        bodyOverflowY: getComputedStyle(document.body).overflowY,
        treeOverflowY: getComputedStyle(
          document.getElementById('flow-tree-list')!,
        ).overflowY,
      }))
      expect(narrowStyles).toEqual({
        bodyOverflowY: 'auto',
        treeOverflowY: 'visible',
      })
      await uiPage.setViewportSize({ width: 1280, height: 720 })

      const parentCard = uiPage.locator('[data-node-id="parent"]')
      await parentCard.waitFor()
      const thumbLoaded = await parentCard.locator('img').evaluate((img) => {
        const el = img as HTMLImageElement
        return el.complete && el.naturalWidth > 0
      })
      expect(thumbLoaded).toBe(true)

      // Launch trace on parent and verify mid-flow capture disables Open live here.
      await parentCard.click()
      const openLiveBtn = uiPage.locator('[data-action="open-live"]')
      const openTraceBtn = uiPage.locator('[data-action="open-trace"]')
      expect(await openLiveBtn.isDisabled()).toBe(false)
      expect(await openTraceBtn.isDisabled()).toBe(false)

      await openTraceBtn.click()
      await expect.poll(() => traceLaunches.length).toBe(1)
      expect(traceLaunches[0]).toContain('nodes/parent/trace.zip')

      await uiPage.locator('[data-capture-slug="01-mid-flow"]').click()
      expect(await openLiveBtn.isDisabled()).toBe(true)
      const reasonsText = await uiPage
        .locator('[data-role="action-reasons"]')
        .textContent()
      expect(reasonsText?.toLowerCase()).toContain(
        'mid-flow captures do not create checkpoints',
      )

      await uiPage.locator('[data-capture-slug=""]').click()
      expect(await openLiveBtn.isDisabled()).toBe(false)

      // Inspect failed node: error, a11y snapshot, disabled Open live here, enabled Replay from parent.
      await uiPage.locator('[data-node-id="fail-child"]').click()
      expect(
        await uiPage.locator('[data-role="node-error"]').textContent(),
      ).toContain('intentional viewer failure')
      expect(await openLiveBtn.isDisabled()).toBe(true)
      expect(
        await uiPage.locator('[data-action="replay-parent"]').isDisabled(),
      ).toBe(false)
      await expect
        .poll(async () =>
          uiPage.locator('[data-role="a11y-view"]').textContent(),
        )
        .toContain('Branch failure message')

      // Inspect skipped node: both live buttons disabled.
      await uiPage.locator('[data-node-id="skipped-child"]').click()
      expect(await openLiveBtn.isDisabled()).toBe(true)
      expect(
        await uiPage.locator('[data-action="replay-parent"]').isDisabled(),
      ).toBe(true)

      // Replay child from parent -> stepping -> Take over via UI -> handed-over -> Stop.
      await uiPage.locator('[data-node-id="child"]').click()
      await uiPage.locator('[data-control="replay-speed"]').selectOption('250')
      await uiPage.locator('[data-action="replay-parent"]').click()
      await step1Reached
      expect(spy.launchSlowMos.at(-1)).toBe(250)

      const sessionsPanel = uiPage.locator('#sessions-list')
      await sessionsPanel.getByText('stepping').waitFor()
      expect(
        await sessionsPanel.locator('[data-action="pause"]').isVisible(),
      ).toBe(true)
      const takeOverBtn = sessionsPanel.locator('[data-action="take-over"]')
      expect(await takeOverBtn.isDisabled()).toBe(false)

      await takeOverBtn.click()
      resolveStep1Release()

      await sessionsPanel.getByText('handed-over').waitFor()
      expect(await takeOverBtn.isDisabled()).toBe(true)
      expect(step2RanDuringLive).toBe(false)

      await sessionsPanel.locator('[data-action="stop"]').click()
      await sessionsPanel.getByText('No active live sessions.').waitFor()

      // Step manually with 0ms speed -> Next step -> paused before step 2 -> Play rest -> ready -> Stop.
      gateLiveStep1 = false
      await uiPage.locator('[data-control="replay-speed"]').selectOption('0')
      await uiPage.locator('[data-action="step-manual"]').click()
      await sessionsPanel.getByText('paused').waitFor()
      expect(spy.launchSlowMos.at(-1)).toBe(0)
      await sessionsPanel.getByText('next: visit child step 1').waitFor()

      await sessionsPanel.locator('[data-action="next-step"]').click()
      await sessionsPanel.getByText('next: child step 2').waitFor()

      await sessionsPanel.locator('[data-action="play-rest"]').click()
      await sessionsPanel.getByText('ready').waitFor()

      await sessionsPanel.locator('[data-action="stop"]').click()
      await sessionsPanel.getByText('No active live sessions.').waitFor()

      // Open live here on parent -> direct browser window close updates SSE panel automatically.
      await parentCard.click()
      await openLiveBtn.click()
      await sessionsPanel.getByText('ready').waitFor()
      expect(
        await sessionsPanel.locator('[data-action="take-over"]').isDisabled(),
      ).toBe(true)

      const jumpHandle = spy.handles[spy.handles.length - 1]!
      await jumpHandle.page.close()
      await sessionsPanel.getByText('No active live sessions.').waitFor()

      expect(pageErrors).toEqual([])
    } finally {
      await uiBrowser.close()
      await viewerServer.close()
    }

    expect(await readdir(leasesDir(stateDir))).toEqual([])
    expect(await readdir(branchesDir(stateDir))).toEqual([])
  }, 60_000)
})
