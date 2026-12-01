import { closeSync, openSync, writeSync } from 'node:fs'
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileRangeBlob } from '#/file-blob.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Past 4 GiB, where fs.openAsBlob wrapped sizes around. Sparse, so it uses no disk.
const SIZE = 5 * 2 ** 30 + 123
const MARK_AT = 4 * 2 ** 30 + 7
const MARK = new TextEncoder().encode('past-4-gib')

let dir: string
let path: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lv-file-blob-'))
  path = join(dir, 'big.mp4')
  await writeFile(path, 'head')
  await truncate(path, SIZE)
  const fd = openSync(path, 'r+')
  writeSync(fd, MARK, 0, MARK.length, MARK_AT)
  writeSync(fd, MARK, 0, MARK.length, SIZE - MARK.length)
  closeSync(fd)
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer())

describe('FileRangeBlob', () => {
  it('reports the true size of a file over 4 GiB and is a Blob', () => {
    const blob = new FileRangeBlob(path, 'video/mp4')
    expect(blob.size).toBe(SIZE)
    expect(blob.type).toBe('video/mp4')
    expect(blob).toBeInstanceOf(Blob)
  })

  it('reads slices from anywhere in the file, including past 4 GiB and the very end', async () => {
    const blob = new FileRangeBlob(path)
    expect(new TextDecoder().decode(await bytesOf(blob.slice(0, 4)))).toBe(
      'head',
    )
    expect(await bytesOf(blob.slice(MARK_AT, MARK_AT + MARK.length))).toEqual(
      MARK,
    )
    expect(await bytesOf(blob.slice(-MARK.length))).toEqual(MARK)
    expect(blob.slice(SIZE - 3, SIZE + 100).size).toBe(3)
    expect(blob.slice(10, 5).size).toBe(0)
  })

  it('refuses whole-file reads so a large video is never loaded into memory', async () => {
    const blob = new FileRangeBlob(path)
    await expect(blob.arrayBuffer()).rejects.toThrow('slice()')
    expect(() => blob.stream()).toThrow('slice()')
  })
})
