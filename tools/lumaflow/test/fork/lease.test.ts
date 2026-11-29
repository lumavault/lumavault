import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeCheckpoint } from '#/fork/checkpoint'
import {
  branchesDir,
  checkpointsDir,
  createLease,
  pruneCheckpoints,
  saveLease,
  sweepOrphans,
} from '#/fork/lease'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []

async function makeTempStateDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lumaflow-lease-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe('PID lease orphan sweep and checkpoint pruning', () => {
  it('removes dead-PID leases and orphaned branch dirs while preserving live sessions', async () => {
    const stateDir = await makeTempStateDir()
    const aliveDir = join(branchesDir(stateDir), 'b-alive')
    const deadDir = join(branchesDir(stateDir), 'b-dead')
    const unleasedDir = join(branchesDir(stateDir), 'b-unleased')
    await mkdir(aliveDir, { recursive: true })
    await mkdir(deadDir, { recursive: true })
    await mkdir(unleasedDir, { recursive: true })

    const aliveLease = await createLease(stateDir, 'session', 1001)
    await saveLease(stateDir, {
      ...aliveLease,
      dirs: [aliveDir],
      checkpoints: ['cp-old'],
    })

    const deadLease = await createLease(stateDir, 'run', 2002)
    await saveLease(stateDir, {
      ...deadLease,
      dirs: [deadDir],
    })

    const swept = await sweepOrphans({
      stateDir,
      isAlive: (pid) => pid === 1001,
    })

    expect(swept.removedLeases).toEqual([deadLease.id])
    expect([...swept.removedDirs].sort()).toEqual([deadDir, unleasedDir].sort())
    expect(await readdir(branchesDir(stateDir))).toEqual(['b-alive'])
  })

  it('prunes superseded checkpoints while skipping checkpoints leased by a live replay', async () => {
    const stateDir = await makeTempStateDir()
    const seedFileDir = join(stateDir, 'seed')
    await mkdir(seedFileDir, { recursive: true })
    await writeFile(join(seedFileDir, 'marker.txt'), 'ok', 'utf8')

    await writeCheckpoint({
      stateDir,
      id: 'cp-keep',
      parentId: null,
      databases: {},
      sourceDirs: { data: seedFileDir },
    })
    await writeCheckpoint({
      stateDir,
      id: 'cp-leased-old',
      parentId: null,
      databases: {},
      sourceDirs: { data: seedFileDir },
    })
    await writeCheckpoint({
      stateDir,
      id: 'cp-stale',
      parentId: null,
      databases: {},
      sourceDirs: { data: seedFileDir },
    })

    const liveSession = await createLease(stateDir, 'session', 5001)
    await saveLease(stateDir, {
      ...liveSession,
      checkpoints: ['cp-leased-old'],
    })

    const result = await pruneCheckpoints({
      stateDir,
      keepCheckpointIds: new Set(['cp-keep']),
      isAlive: (pid) => pid === 5001,
    })

    expect(result.prunedCheckpoints).toEqual(['cp-stale'])
    expect(result.skippedLeasedCheckpoints).toEqual(['cp-leased-old'])
    expect((await readdir(checkpointsDir(stateDir))).sort()).toEqual([
      'cp-keep',
      'cp-leased-old',
    ])
  })
})
