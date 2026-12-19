import { resolve } from 'node:path'

import type { CliIo } from '../runner/cli'
import { DEFAULT_DATABASE_URL } from './constants'
import {
  forkWorktree,
  removeFork,
  resetFork,
  snapshotGolden,
  sweepForks,
  type DevConfig,
  type ForkInfo,
} from './dev'
import { mainCheckout, worktreeRoot } from './git'

export const DEV_USAGE =
  'usage: lumaflow dev <snapshot|fork|reset|remove|sweep> [--worktree <path>]'

const WORKTREE_COMMANDS = new Set(['fork', 'reset', 'remove'])
const COMMANDS = new Set(['snapshot', 'sweep', ...WORKTREE_COMMANDS])

export interface ParsedDevArgs {
  readonly command: string
  readonly worktree?: string
}

export function parseDevArgs(args: readonly string[]): ParsedDevArgs {
  const [command, ...rest] = args
  if (!command || !COMMANDS.has(command)) {
    throw new Error(DEV_USAGE)
  }
  let worktree: string | undefined
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!
    const [flag, inline] = token.startsWith('--worktree=')
      ? ['--worktree', token.slice('--worktree='.length)]
      : [token, undefined]
    if (flag !== '--worktree' || !WORKTREE_COMMANDS.has(command)) {
      throw new Error(`unexpected argument: ${token}`)
    }
    const value = inline ?? rest[++i]
    if (!value || value.startsWith('--')) {
      throw new Error('missing value for --worktree')
    }
    worktree = value
  }
  return { command, ...(worktree !== undefined ? { worktree } : {}) }
}

function printFork(fork: ForkInfo, io: CliIo): void {
  io.stdout(`DATABASE_URL=${fork.databaseUrl}`)
  io.stdout(`LUMAVAULT_DATA_DIR=${fork.dataDir}`)
}

function seconds(startedAt: number): string {
  return `${((Date.now() - startedAt) / 1000).toFixed(1)}s`
}

// Status goes to stderr so stdout holds only the KEY=value lines a script can read.
export async function runDevCli(
  args: readonly string[],
  io: CliIo,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let parsed: ParsedDevArgs
  try {
    parsed = parseDevArgs(args)
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  const startedAt = Date.now()
  try {
    const config: DevConfig = {
      mainRoot: await mainCheckout(cwd),
      databaseUrl: env.DATABASE_URL || DEFAULT_DATABASE_URL,
    }
    const worktree = () => worktreeRoot(resolve(cwd, parsed.worktree ?? '.'))

    switch (parsed.command) {
      case 'snapshot': {
        const { cancelledDownloads } = await snapshotGolden(config)
        io.stderr(
          `lumaflow dev: saved the golden snapshot in ${seconds(startedAt)}, cancelled ${cancelledDownloads} pending download(s)`,
        )
        return 0
      }
      case 'fork': {
        const { fork, created } = await forkWorktree(config, await worktree())
        io.stderr(
          created
            ? `lumaflow dev: forked ${fork.name} in ${seconds(startedAt)}`
            : `lumaflow dev: ${fork.name} already has a fork; lumaflow dev reset replaces it`,
        )
        printFork(fork, io)
        return 0
      }
      case 'reset': {
        const fork = await resetFork(config, await worktree())
        io.stderr(`lumaflow dev: reset ${fork.name} in ${seconds(startedAt)}`)
        printFork(fork, io)
        return 0
      }
      case 'remove': {
        const fork = await removeFork(config, await worktree())
        io.stderr(`lumaflow dev: removed ${fork.name}`)
        return 0
      }
      default: {
        const result = await sweepForks(config)
        for (const db of result.droppedDatabases) {
          io.stderr(`lumaflow dev: dropped database ${db}`)
        }
        for (const dir of result.removedDirs) {
          io.stderr(`lumaflow dev: removed ${dir}`)
        }
        io.stderr(
          `lumaflow dev: swept ${result.droppedDatabases.length} database(s) and ${result.removedDirs.length} folder(s)`,
        )
        return 0
      }
    }
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }
}
