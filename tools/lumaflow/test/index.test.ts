import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defineFlowTree, loadFlowTree, runCli } from '#/index'
import { describe, expect, it } from 'vitest'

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

function listTsFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...listTsFiles(full))
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.mjs')) {
      files.push(full)
    }
  }
  return files
}

describe('lumaflow CLI scaffold', () => {
  it('runs an empty flow tree and exits with code 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lumaflow-cli-'))
    try {
      const entry = join(dir, 'empty.mjs')
      writeFileSync(entry, 'export default { flows: [] }\n')
      const { io, out, err } = captureIo()

      const code = await runCli(['run', entry], io, dir)

      expect(code).toBe(0)
      expect(out).toEqual(['lumaflow: 0 flows to run'])
      expect(err).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('returns exit code 1 for invalid arguments or bad entrypoints', async () => {
    const { io, err } = captureIo()
    expect(await runCli([], io)).toBe(1)
    expect(await runCli(['unknown', 'foo.ts'], io)).toBe(1)
    expect(err.length).toBe(2)

    const dir = mkdtempSync(join(tmpdir(), 'lumaflow-bad-'))
    try {
      const bad = join(dir, 'bad.mjs')
      writeFileSync(bad, 'export default { notFlows: true }\n')
      await expect(loadFlowTree(bad, dir)).rejects.toThrow(/defineFlowTree/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves flow definitions passed to defineFlowTree', () => {
    const tree = defineFlowTree({ flows: [] })
    expect(tree.flows).toEqual([])
  })

  it('keeps tools/lumaflow free of imports from LumaVault packages', () => {
    const srcRoot = resolve(import.meta.dirname, '..', 'src')
    const forbidden =
      /from\s+['"](?:@lumavault\/(?!lumaflow)|(?:\.\.\/)*(?:apps|packages|e2e)\/)/
    for (const file of listTsFiles(srcRoot)) {
      const content = readFileSync(file, 'utf8')
      expect(content, `${file} imports LumaVault code`).not.toMatch(forbidden)
    }
  })
})
