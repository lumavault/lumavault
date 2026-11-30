import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveRunArtifactPath, resolveSafeChildPath } from '#/index'
import { getStaticMimeType, ViewerPathError } from '#/viewer/files'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lumaflow-viewer-files-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('viewer safe path resolution and MIME types', () => {
  it('resolves valid relative child files and rejects traversal or symlink escapes', async () => {
    const root = makeTempDir()
    const baseDir = join(root, 'base')
    const outsideFile = join(root, 'secret.txt')
    mkdirSync(join(baseDir, 'sub'), { recursive: true })
    writeFileSync(join(baseDir, 'index.html'), '<h1>ok</h1>', 'utf8')
    writeFileSync(join(baseDir, 'sub', 'shot.png'), 'png', 'utf8')
    writeFileSync(outsideFile, 'secret', 'utf8')
    symlinkSync(outsideFile, join(baseDir, 'escape-link.txt'))

    expect(await resolveSafeChildPath(baseDir, 'index.html')).toContain(
      'index.html',
    )
    expect(await resolveSafeChildPath(baseDir, 'sub/shot.png')).toContain(
      'shot.png',
    )

    const invalidPaths = [
      '',
      'a\0b',
      'sub\\shot.png',
      '/etc/passwd',
      '../secret.txt',
      'sub/../../secret.txt',
      './index.html',
      'sub//shot.png',
      'sub',
      'escape-link.txt',
    ]

    for (const candidate of invalidPaths) {
      await expect(resolveSafeChildPath(baseDir, candidate)).rejects.toThrow(
        ViewerPathError,
      )
    }

    await expect(
      resolveSafeChildPath(baseDir, 'does-not-exist.png'),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('validates runId and resolves run artifacts including mid-flow captures', async () => {
    const stateDir = makeTempDir()
    const captureDir = join(
      stateDir,
      'runs',
      'run-2026',
      'nodes',
      'login',
      'captures',
      '01-after-submit',
    )
    mkdirSync(captureDir, { recursive: true })
    writeFileSync(join(captureDir, 'viewport.png'), 'png', 'utf8')

    const resolved = await resolveRunArtifactPath(
      stateDir,
      'run-2026',
      'nodes/login/captures/01-after-submit/viewport.png',
    )
    expect(resolved).toContain('01-after-submit')

    await expect(
      resolveRunArtifactPath(stateDir, '../evil', 'viewport.png'),
    ).rejects.toThrow(ViewerPathError)
  })

  it('maps static and artifact extensions to expected MIME types', () => {
    expect(getStaticMimeType('app.js')).toBe(
      'application/javascript; charset=utf-8',
    )
    expect(getStaticMimeType('mod.mjs')).toBe(
      'application/javascript; charset=utf-8',
    )
    expect(getStaticMimeType('index.html')).toBe('text/html; charset=utf-8')
    expect(getStaticMimeType('styles.css')).toBe('text/css; charset=utf-8')
    expect(getStaticMimeType('a11y.json')).toBe(
      'application/json; charset=utf-8',
    )
    expect(getStaticMimeType('shot.png')).toBe('image/png')
    expect(getStaticMimeType('trace.zip')).toBe('application/zip')
    expect(getStaticMimeType('data.bin')).toBe('application/octet-stream')
  })
})
