import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseUiArgs, runCli, type ViewerServerOptions } from '#/index'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-viewer-cli-'))
  tempDirs.push(dir)
  return dir
}

function captureIo() {
  const out: string[] = []
  const err: string[] = []
  return {
    io: {
      stdout: (line: string) => out.push(line),
      stderr: (line: string) => err.push(line),
    },
    out,
    err,
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('lumaflow CLI ui subcommand', () => {
  it('parses valid ui flags and rejects malformed arguments', () => {
    expect(parseUiArgs(['flows.ts'])).toEqual({
      entryPath: 'flows.ts',
      open: true,
    })

    expect(
      parseUiArgs([
        'flows.ts',
        '--state-dir=.custom',
        '--port',
        '0',
        '--no-open',
      ]),
    ).toEqual({
      entryPath: 'flows.ts',
      stateDir: '.custom',
      port: 0,
      open: false,
    })

    expect(() => parseUiArgs([])).toThrow(/usage: lumaflow ui/)
    expect(() => parseUiArgs(['a.ts', 'b.ts'])).toThrow(/unexpected argument/)
    expect(() => parseUiArgs(['a.ts', '--unknown'])).toThrow(/unknown option/)
    expect(() => parseUiArgs(['a.ts', '--no-open=true'])).toThrow(
      /does not take a value/,
    )
    expect(() => parseUiArgs(['a.ts', '--port', '70000'])).toThrow(
      /between 0 and 65535/,
    )
    expect(() => parseUiArgs(['a.ts', '--port', 'abc'])).toThrow(
      /between 0 and 65535/,
    )
  })

  it('starts the viewer server via runCli, honors --no-open, and closes cleanly on shutdown', async () => {
    const dir = makeTempDir()
    const entry = join(dir, 'flows.mjs')
    writeFileSync(entry, 'export default { flows: [] }\n', 'utf8')

    let capturedOptions: ViewerServerOptions | undefined
    let closedCalls = 0
    const openedUrls: string[] = []
    let releaseShutdown!: () => void

    const { io, out, err } = captureIo()
    const codePromise = runCli(
      ['ui', entry, '--state-dir', 'custom-state', '--port', '4400'],
      io,
      dir,
      {
        installSignalHandlers: false,
        openBrowser(url) {
          openedUrls.push(url)
        },
        waitForShutdown: () =>
          new Promise<void>((resolveWait) => {
            releaseShutdown = resolveWait
          }),
        async startViewerServer(opts) {
          capturedOptions = opts
          return {
            host: '127.0.0.1',
            port: opts.port ?? 4400,
            url: `http://127.0.0.1:${opts.port ?? 4400}`,
            stateDir: opts.stateDir ?? '',
            listSessions: () => [],
            async close() {
              closedCalls += 1
            },
          }
        },
      },
    )

    await new Promise((r) => setTimeout(r, 20))
    expect(openedUrls).toEqual(['http://127.0.0.1:4400'])
    expect(capturedOptions?.stateDir).toBe(resolve(dir, 'custom-state'))
    expect(out.join('\n')).toContain('http://127.0.0.1:4400')
    expect(out.join('\n')).toContain('live replay buttons are disabled')

    releaseShutdown()
    expect(await codePromise).toBe(0)
    expect(err).toEqual([])
    expect(closedCalls).toBe(1)

    const noOpenUrls: string[] = []
    const noOpenIo = captureIo()
    const noOpenCode = await runCli(
      ['ui', entry, '--no-open', '--port', '0'],
      noOpenIo.io,
      dir,
      {
        installSignalHandlers: false,
        openBrowser(url) {
          noOpenUrls.push(url)
        },
        async startViewerServer() {
          return {
            host: '127.0.0.1',
            port: 5511,
            url: 'http://127.0.0.1:5511',
            stateDir: dir,
            listSessions: () => [],
            async close() {},
          }
        },
      },
    )
    expect(noOpenCode).toBe(0)
    expect(noOpenUrls).toEqual([])
  })

  it('returns exit code 1 when entry file fails to load', async () => {
    const dir = makeTempDir()
    const { io, err } = captureIo()
    const code = await runCli(['ui', join(dir, 'missing.mjs')], io, dir)
    expect(code).toBe(1)
    expect(err.join('\n')).toMatch(/missing\.mjs/)
  })
})
