import { parseDevArgs } from '#/dev/cli'
import { DEV_DB_PREFIX } from '#/dev/constants'
import { forkName } from '#/dev/dev'
import { parseWorktreeList } from '#/dev/git'
import { DB_PREFIX, runCli } from '#/index'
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

describe('lumaflow dev arguments', () => {
  it('parses each subcommand and the worktree flag', () => {
    expect(parseDevArgs(['snapshot'])).toEqual({ command: 'snapshot' })
    expect(parseDevArgs(['sweep'])).toEqual({ command: 'sweep' })
    expect(parseDevArgs(['fork'])).toEqual({ command: 'fork' })
    expect(parseDevArgs(['reset', '--worktree', '../wt'])).toEqual({
      command: 'reset',
      worktree: '../wt',
    })
    expect(parseDevArgs(['remove', '--worktree=/tmp/wt'])).toEqual({
      command: 'remove',
      worktree: '/tmp/wt',
    })
  })

  it('rejects unknown commands, stray arguments and a bare worktree flag', () => {
    expect(() => parseDevArgs([])).toThrow(/usage: lumaflow dev/)
    expect(() => parseDevArgs(['clone'])).toThrow(/usage: lumaflow dev/)
    expect(() => parseDevArgs(['fork', 'extra'])).toThrow(
      /unexpected argument: extra/,
    )
    expect(() => parseDevArgs(['snapshot', '--worktree', 'x'])).toThrow(
      /unexpected argument/,
    )
    expect(() => parseDevArgs(['fork', '--worktree'])).toThrow(
      /missing value for --worktree/,
    )
  })

  it('routes lumaflow dev through the main command line entry', async () => {
    const { io, err } = captureIo()
    expect(await runCli(['dev', 'nope'], io)).toBe(1)
    expect(err.join('\n')).toMatch(/usage: lumaflow dev/)
  })
})

describe('lumaflow dev names', () => {
  it('turns a worktree folder into a Postgres-safe fork name', () => {
    expect(forkName('/repo/.claude/worktrees/awesome-hypatia-a70a14')).toBe(
      'awesome_hypatia_a70a14',
    )
    expect(forkName('/x/My.Feature--Branch/')).toBe('my_feature_branch')
  })

  it('keeps dev and flow database prefixes apart so neither sweep sees the other', () => {
    expect(DEV_DB_PREFIX.startsWith(DB_PREFIX)).toBe(false)
    expect(DB_PREFIX.startsWith(DEV_DB_PREFIX)).toBe(false)
  })

  it('parses git worktree list output and marks prunable worktrees', () => {
    const porcelain = [
      'worktree /repo',
      'HEAD abc',
      'branch refs/heads/main',
      '',
      'worktree /repo/.claude/worktrees/a',
      'HEAD def',
      'branch refs/heads/a',
      '',
      'worktree /gone/b',
      'HEAD 123',
      'detached',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\n')
    expect(parseWorktreeList(porcelain)).toEqual([
      { path: '/repo', prunable: false },
      { path: '/repo/.claude/worktrees/a', prunable: false },
      { path: '/gone/b', prunable: true },
    ])
  })
})
