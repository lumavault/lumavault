import { resolve } from 'node:path'
import { assertCheckpointId } from '#/fork/checkpoint'
import { DEFAULT_STATE_DIR_NAME } from '#/fork/constants'
import { assertRunId } from '#/runner/artifacts'
import type { CliIo } from '#/runner/cli'
import { assertNodeId } from '#/runner/graph'
import type { FlowTree } from '#/runner/types'

import { REPLAY_MODES } from './constants'
import { openLiveSession, replayNodeFromParent } from './session'
import type {
  LiveSession,
  LiveSessionSnapshot,
  OpenLiveSessionOptions,
  ParsedReplayArgs,
  ReplayMode,
  ReplayNodeFromParentOptions,
} from './types'

export const REPLAY_USAGE =
  'usage: lumaflow replay <entry-file> [nodeId] [--mode jump|step] [--checkpoint <id>] [--run <runId>] [--slow-mo <ms>] [--manual] [--state-dir <dir>]'

export interface ReplayCliOptions {
  readonly loadFlowTree?: (entryPath: string, cwd?: string) => Promise<FlowTree>
  readonly openLiveSession?: (
    options: OpenLiveSessionOptions,
  ) => Promise<LiveSession>
  readonly replayNodeFromParent?: (
    options: ReplayNodeFromParentOptions,
  ) => Promise<LiveSession>
  readonly bindStdin?: boolean
  readonly installSignalHandlers?: boolean
  readonly stdin?: NodeJS.ReadableStream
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

function isReplayMode(value: string): value is ReplayMode {
  return (REPLAY_MODES as readonly string[]).includes(value)
}

export function parseReplayArgs(args: readonly string[]): ParsedReplayArgs {
  let entryPath: string | undefined
  let target: string | undefined
  let mode: ReplayMode = 'jump'
  let checkpointId: string | undefined
  let runId: string | undefined
  let slowMoMs: number | undefined
  let manual: boolean | undefined
  let stateDir: string | undefined

  for (let i = 0; i < args.length; i++) {
    const token = args[i]
    if (!token) continue

    if (!token.startsWith('--')) {
      if (entryPath === undefined) {
        entryPath = token
        continue
      }
      if (target === undefined) {
        target = token
        continue
      }
      throw new Error(`unexpected argument: ${token}`)
    }

    const eqIndex = token.indexOf('=')
    const flag = eqIndex === -1 ? token : token.slice(0, eqIndex)
    const inlineValue = eqIndex === -1 ? undefined : token.slice(eqIndex + 1)

    if (flag === '--mode') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      if (!isReplayMode(parsed.value)) {
        throw new Error(`--mode must be jump or step, got ${parsed.value}`)
      }
      mode = parsed.value
      continue
    }

    if (flag === '--checkpoint') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      assertCheckpointId(parsed.value)
      checkpointId = parsed.value
      continue
    }

    if (flag === '--run') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      assertRunId(parsed.value)
      runId = parsed.value
      continue
    }

    if (flag === '--slow-mo') {
      const parsed = readFlagValue(args, i, flag, inlineValue)
      i = parsed.nextIndex
      if (!/^(?:0|[1-9]\d*)$/.test(parsed.value)) {
        throw new Error(
          `--slow-mo must be a non-negative integer, got ${parsed.value}`,
        )
      }
      slowMoMs = Number(parsed.value)
      continue
    }

    if (flag === '--manual') {
      if (inlineValue !== undefined) {
        throw new Error('--manual does not take a value')
      }
      manual = true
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
    throw new Error(REPLAY_USAGE)
  }

  if (target !== undefined) {
    assertNodeId(target)
  }

  if (manual && mode !== 'step') {
    throw new Error('--manual requires --mode step')
  }

  if (mode === 'step' && !target) {
    throw new Error(`${REPLAY_USAGE} (step mode requires <nodeId>)`)
  }

  if (mode === 'jump' && !target && !checkpointId) {
    throw new Error(`${REPLAY_USAGE} (provide <nodeId> or --checkpoint <id>)`)
  }

  return {
    entryPath,
    ...(target !== undefined ? { target } : {}),
    mode,
    ...(checkpointId !== undefined ? { checkpointId } : {}),
    ...(runId !== undefined ? { runId } : {}),
    ...(slowMoMs !== undefined ? { slowMoMs } : {}),
    ...(manual !== undefined ? { manual } : {}),
    ...(stateDir !== undefined ? { stateDir } : {}),
  }
}

export async function runReplayCommand(
  args: readonly string[],
  io: CliIo,
  cwd: string = process.cwd(),
  options: ReplayCliOptions = {},
): Promise<number> {
  let parsed: ParsedReplayArgs
  try {
    parsed = parseReplayArgs(args)
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  let tree: FlowTree
  try {
    const load =
      options.loadFlowTree ?? (await import('#/runner/cli')).loadFlowTree
    tree = await load(parsed.entryPath, cwd)
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }

  if (!tree.stack) {
    io.stderr('flow tree must define a stack for live replay')
    return 1
  }

  const stateDir = resolve(cwd, parsed.stateDir ?? DEFAULT_STATE_DIR_NAME)
  let hadError = false
  let lastLoggedStep = ''
  let lastLoggedPaused = ''
  let lastLoggedStatus = ''

  const onStateChange = (snapshot: LiveSessionSnapshot) => {
    if (snapshot.status === 'error') {
      hadError = true
    }
    if (snapshot.currentStep && snapshot.currentStep !== lastLoggedStep) {
      lastLoggedStep = snapshot.currentStep
      io.stdout(`  STEP  ${snapshot.currentStep}`)
    }
    if (snapshot.status === 'paused' && snapshot.nextStep) {
      const pausedKey = `${snapshot.completedSteps.length}:${snapshot.nextStep}`
      if (pausedKey !== lastLoggedPaused) {
        lastLoggedPaused = pausedKey
        io.stdout(
          `  WAIT  ${snapshot.nextStep} (${snapshot.completedSteps.length + 1}/${snapshot.totalSteps})`,
        )
      }
    }
    if (snapshot.status !== lastLoggedStatus) {
      lastLoggedStatus = snapshot.status
      if (snapshot.status === 'handed-over') {
        io.stdout('lumaflow: handed over to browser for manual control')
      } else if (snapshot.status === 'ready' && snapshot.mode === 'step') {
        io.stdout('lumaflow: replay steps complete; browser remains open')
      } else if (snapshot.status === 'error') {
        io.stderr(
          `lumaflow: step failed (${snapshot.error ?? 'unknown error'}); browser remains open for inspection`,
        )
      }
    }
  }

  try {
    const session =
      parsed.mode === 'jump'
        ? await (options.openLiveSession ?? openLiveSession)({
            stack: tree.stack,
            stateDir,
            ...(parsed.checkpointId !== undefined
              ? { checkpointId: parsed.checkpointId }
              : {}),
            ...(parsed.target !== undefined ? { nodeId: parsed.target } : {}),
            ...(parsed.runId !== undefined ? { runId: parsed.runId } : {}),
            ...(parsed.slowMoMs !== undefined
              ? { slowMoMs: parsed.slowMoMs }
              : {}),
            onStateChange,
          })
        : await (options.replayNodeFromParent ?? replayNodeFromParent)({
            tree,
            nodeId: parsed.target!,
            stateDir,
            ...(parsed.checkpointId !== undefined
              ? { checkpointId: parsed.checkpointId }
              : {}),
            ...(parsed.runId !== undefined ? { runId: parsed.runId } : {}),
            ...(parsed.slowMoMs !== undefined
              ? { slowMoMs: parsed.slowMoMs }
              : {}),
            ...(parsed.manual !== undefined ? { manual: parsed.manual } : {}),
            onStateChange,
          })

    const initial = session.getState()
    io.stdout(
      `lumaflow: live ${initial.mode} session ${initial.sessionId} (${initial.portalUrl ?? initial.currentUrl ?? 'browser open'})`,
    )
    if (initial.mode === 'step') {
      io.stdout(
        "Controls: 'n' next step, 'p' pause, 'r' play rest, 't' take over, 'q' or Ctrl+C to stop.",
      )
    } else {
      io.stdout("Press 'q' or Ctrl+C, or close the browser window, to stop.")
    }

    const onSignal = () => {
      void session.stop().catch(() => {})
    }
    if (options.installSignalHandlers !== false) {
      process.on('SIGINT', onSignal)
      process.on('SIGTERM', onSignal)
    }

    const stdin = options.stdin ?? process.stdin
    let onStdinData: ((chunk: Buffer | string) => void) | undefined
    if (options.bindStdin !== false && stdin.readable) {
      onStdinData = (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
        const normalized = text.trim().toLowerCase()
        if (normalized === 'q') {
          void session.stop().catch(() => {})
          return
        }
        if (parsed.mode !== 'step') return
        if (normalized === 'n') {
          session.nextStep()
        } else if (normalized === 'p') {
          session.pause()
        } else if (normalized === 'r') {
          session.playRest()
        } else if (normalized === 't') {
          session.takeOver()
        } else if (normalized === '' && /[\r\n]/.test(text)) {
          if (session.getState().status === 'paused') {
            session.nextStep()
          } else {
            session.takeOver()
          }
        }
      }
      stdin.on('data', onStdinData)
      stdin.resume?.()
    }

    try {
      const finalState = await session.waitUntilClosed()
      return hadError || finalState.status === 'error' ? 1 : 0
    } finally {
      if (options.installSignalHandlers !== false) {
        process.off('SIGINT', onSignal)
        process.off('SIGTERM', onSignal)
      }
      if (onStdinData) {
        stdin.off('data', onStdinData)
        stdin.pause?.()
      }
    }
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err))
    return 1
  }
}
