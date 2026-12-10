import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dumpDatabase, pruneMigrationDumps } from '#/db/dump.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lv-dumps-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('pruneMigrationDumps', () => {
  it('keeps the newest dumps, drops unfinished ones, and leaves other files alone', async () => {
    const dumps = Array.from(
      { length: 7 },
      (_, day) => `lumavault-2026-12-0${day + 1}T03-00-00Z.dump`,
    )
    for (const name of [
      ...dumps,
      'lumavault-2026-12-08T03-00-00Z.dump.partial',
      'notes.txt',
    ]) {
      await writeFile(join(dir, name), '')
    }

    await pruneMigrationDumps(dir, 5)

    expect((await readdir(dir)).sort()).toEqual(
      [...dumps.slice(2), 'notes.txt'].sort(),
    )
  })
})

describe('dumpDatabase', () => {
  it('fails without leaving a file when pg_dump cannot reach Postgres', async () => {
    await expect(
      dumpDatabase('postgres://lumavault:secret@127.0.0.1:1/lumavault', dir),
    ).rejects.toThrow('so no migration ran')
    expect(await readdir(dir)).toEqual([])
  })
})
