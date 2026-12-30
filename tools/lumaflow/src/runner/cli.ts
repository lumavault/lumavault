import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { DEFAULT_STATE_DIR_NAME } from '../fork/constants'
import { runReplayCommand, type ReplayCliOptions } from '../replay/cli'
import { runFlowTree } from './execute'
import type { FlowTree, RunFlowTreeOptions, RunFlowTreeResult } from './types'

export interface CliIo {
  stdout: (line: string) => void
  stderr: (line: string) => void
}

export interface ParsedRunArgs {
  readonly entryPath: string
  readonly filters: readonly string[]
  readonly concurrency?: number
  readonly stateDir?: string
}

export interface RunCliOptions extends ReplayCliOptions {
  readonly runFlowTree?: (
    tree: FlowTree,
    options?: RunFlowTreeOptions,
  ) => Promise<RunFlowTreeResult>
}

const DEFAULT_IO: CliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
}

const USAGE =
  'usage: lumaflow <run|replay|ui> <entry-file> [--filter <nodeId>] [--concurrency <n>] [--state-dir <dir>]'

function isFlowTree(value: unknown): value is FlowTree {
  return (
    typeof value === 'object' &&
    value !== null &&
    'flows' in value &&
    Array.isArray((value as { flows: unknown }).flows)
  )
}

export async function loadFlowTree(
  entryPath: string,
  cwd: string = process.cwd(),
): Promise<FlowTree> {
  const fullPath = resolve(cwd, entryPath)
  const mod: unknown = await import(pathToFileURL(fullPath).href)
  const exported =
    typeof mod === 'object' && mod !== null && 'default' in mod
      ? (mod as { default: unknown }).default
      : mod
  if (!isFlowTree(exported)) {
    throw new Error(
      `flow entrypoint ${entryPath} must default-export a flow tree created with defineFlowTree`,
    )
  }
  return exported
}

function readFlagValue(
  args: readonly string[],
  index: number,
  flag: string,
  inlineValue?: string,
): { value: string; nextIndex: number } {
  if (inlineValue !== undefined) {
    if (inlineValue.length === 0) {
      throw new Error(`missing value for ${flag}`)
    }
    return { value: inlineValue, nextIndex: index }
  }
  const value = args[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`missing value for ${flag}`)
  }
  return { value, nextIndex: index + 1 }
}

export function parseRunArgs(args: readonly string[]): ParsedRunArgs {
  let entryPath: string | undefined
  const filters: string[] = []
  let concurrency: number | undefined
  let stateDir: string | undefined

  for (let i = 0; i < args.length; i++) {
    const token = args[i]
    if (!token) continue

    if (!token.startsWith('--')) {
      if (entryPath !== undefined) {
        throw new Error(`unexpected argument: ${token}`)
      }
      entryPath = token
      continue
    }

    const eqIndex = token.indexOf('=')
    const flag = eqIndex === -1 ? token : token.slice(0, eqIndex)
    const inlineValue = eqIndex === -1 ? undefined : token.slice(eqIndex + 1)

    if (flag === '--filter') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      const items = parsed.value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
      if (items.length === 0) {
        throw new Error('missing value for --filter')
      }
      filters.push(...items)
      continue
    }

    if (flag === '--concurrency') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      if (!/^[1-9]\d*$/.test(parsed.value)) {
        throw new Error(
          `--concurrency must be a positive integer, got ${parsed.value}`,
        )
      }
      concurrency = Number(parsed.value)
      continue
    }

    if (flag === '--state-dir') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      stateDir = parsed.value
      continue
    }

    throw new Error(`unknown option: ${flag}`)
  }

  if (!entryPath) {
    throw new Error(USAGE)
  }

  return {
    entryPath,
    filters,
    ...(concurrency !== undefined ? { concurrency } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
  }
}

function printRunSummary(result: RunFlowTreeResult, io: CliIo): void {
  const { manifest, manifestPath } = result
  let passed = 0
  let failed = 0
  let skipped = 0
  for (const nodeId of manifest.nodeOrder) {
    const node = manifest.nodes[nodeId]
    if (!node) continue
    if (node.status === 'passed') passed += 1
    else if (node.status === 'failed') failed += 1
    else skipped += 1
  }

  io.stdout(
    `lumaflow: run ${manifest.runId} (${manifest.status}, ${passed} passed, ${failed} failed, ${skipped} skipped)`,
  )
  for (const nodeId of manifest.nodeOrder) {
    const node = manifest.nodes[nodeId]
    if (!node) continue
    const badge =
      node.status === 'passed'
        ? 'PASS'
        : node.status === 'failed'
          ? 'FAIL'
          : 'SKIP'
    const suffix = node.error ? ` - ${node.error}` : ''
    io.stdout(`  ${badge}  ${node.id} (${node.durationMs}ms)${suffix}`)
  }
  io.stdout(`manifest: ${manifestPath}`)
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  cwd: string = process.cwd(),
  options: RunCliOptions = {},
): Promise<number> {
  const [command, ...rest] = argv
  if (
    !command ||
    (command !== 'run' && command !== 'replay' && command !== 'ui')
  ) {
    io.stderr(USAGE)
    return 1
  }

  if (command === 'replay') {
    return runReplayCommand(rest, io, cwd, {
      ...options,
      loadFlowTree: options.loadFlowTree ?? loadFlowTree,
    })
  }

  if (command === 'ui') {
    const entryPath = rest[0]
    if (!entryPath) {
      io.stderr(USAGE)
      return 1
    }
    try {
      await loadFlowTree(entryPath, cwd)
    } catch (err) {
      io.stderr(err instanceof Error ? err.message : String(err))
      return 1
    }
    io.stderr('lumaflow ui is not implemented yet')
    return 1
  }

  let parsed: ParsedRunArgs
  try {
    parsed = parseRunArgs(rest)
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  let tree: FlowTree
  try {
    tree = await loadFlowTree(parsed.entryPath, cwd)
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  if (tree.flows.length === 0 && parsed.filters.length === 0) {
    io.stdout('lumaflow: 0 flows to run')
    return 0
  }

  const execute = options.runFlowTree ?? runFlowTree
  try {
    const result = await execute(tree, {
      stateDir: resolve(cwd, parsed.stateDir ?? DEFAULT_STATE_DIR_NAME),
      ...(parsed.filters.length > 0 ? { filter: parsed.filters } : {}),
      ...(parsed.concurrency !== undefined
        ? { concurrency: parsed.concurrency }
        : {}),
    })
    printRunSummary(result, io)
    return result.manifest.status === 'passed' ? 0 : 1
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }
}
