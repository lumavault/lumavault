import { resolve } from 'node:path'

import { DEFAULT_STATE_DIR_NAME } from '../fork/constants'
import { createForkManager } from '../fork/manager'
import type { PruneResult } from '../fork/types'
import {
  assertRunId,
  generateRunId,
  rootCheckpointIdForRun,
  runArtifactsDir,
  writeLatestRunPointer,
  writeRunManifest,
} from './artifacts'
import { DEFAULT_CONCURRENCY } from './constants'
import { buildFlowGraph } from './graph'
import {
  buildSkippedNodeResult,
  createPlaywrightBrowserAdapter,
  executeNode,
} from './node'
import type {
  FlowNode,
  FlowTree,
  NodeRunResult,
  RunFlowTreeOptions,
  RunFlowTreeResult,
  RunManifest,
  RunnerBrowserAdapter,
  RunStatus,
} from './types'

export async function runFlowTree<THandles = Record<string, unknown>>(
  tree: FlowTree<THandles>,
  options: RunFlowTreeOptions<THandles> = {},
): Promise<RunFlowTreeResult> {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(
      `concurrency must be a positive integer, got ${concurrency}`,
    )
  }

  const graph = buildFlowGraph(tree.flows, options.filter)
  const stateDir = options.stateDir
    ? resolve(options.stateDir)
    : resolve(process.cwd(), DEFAULT_STATE_DIR_NAME)
  const runId = options.runId ?? generateRunId()
  assertRunId(runId)
  const runDir = runArtifactsDir(stateDir, runId)
  const runStartedAt = new Date().toISOString()

  if (graph.nodeOrder.length === 0) {
    const manifest: RunManifest = {
      runId,
      rootCheckpointId: null,
      startedAt: runStartedAt,
      finishedAt: new Date().toISOString(),
      status: 'passed',
      nodeOrder: [],
      nodes: {},
    }
    const manifestPath = await writeRunManifest(stateDir, manifest)
    await writeLatestRunPointer(stateDir, manifest)
    return { manifest, runDir, manifestPath }
  }

  if (!tree.stack) {
    throw new Error('flow tree must define a stack when flows is non-empty')
  }

  const makeForkManager = options.createForkManager ?? createForkManager
  const makeBrowserAdapter =
    options.createBrowserAdapter ?? createPlaywrightBrowserAdapter

  const manager = await makeForkManager({
    stateDir,
    stack: tree.stack,
    leaseKind: 'run',
    sweepOnStart: options.sweepOnStart ?? true,
    ...(options.installSignalHandlers !== undefined
      ? { installSignalHandlers: options.installSignalHandlers }
      : {}),
    ...(options.dbPrefix !== undefined ? { dbPrefix: options.dbPrefix } : {}),
  })

  let browserAdapter: RunnerBrowserAdapter | undefined
  try {
    const rootCheckpointId = rootCheckpointIdForRun(runId)
    await manager.initRootCheckpoint(rootCheckpointId)
    browserAdapter = await makeBrowserAdapter()

    const results = new Map<string, NodeRunResult>()
    const savedCheckpointIds = new Set<string>([rootCheckpointId])
    const readyQueue: Array<{
      readonly node: FlowNode<THandles>
      readonly parentCheckpointId: string
    }> = graph.roots.map((node) => ({
      node,
      parentCheckpointId: rootCheckpointId,
    }))
    const inFlight = new Set<Promise<void>>()

    const activeBrowser = browserAdapter
    try {
      while (readyQueue.length > 0 || inFlight.size > 0) {
        while (readyQueue.length > 0 && inFlight.size < concurrency) {
          const next = readyQueue.shift()
          if (!next) break
          const task = (async () => {
            const result = await executeNode({
              node: next.node,
              parentCheckpointId: next.parentCheckpointId,
              runId,
              runDir,
              manager,
              browserAdapter: activeBrowser,
              ...(options.browserContextOptions
                ? { browserContextOptions: options.browserContextOptions }
                : {}),
            })
            results.set(next.node.id, result)
            options.onNodeComplete?.(result)

            if (result.status === 'passed' && result.checkpointId) {
              savedCheckpointIds.add(result.checkpointId)
              const children = graph.childrenById.get(next.node.id) ?? []
              for (const child of children) {
                readyQueue.push({
                  node: child,
                  parentCheckpointId: result.checkpointId,
                })
              }
            } else {
              for (const descendantId of graph.getDescendants(next.node.id)) {
                const descendant = graph.nodesById.get(descendantId)
                if (!descendant) continue
                const skipped = buildSkippedNodeResult(descendant)
                results.set(descendantId, skipped)
                options.onNodeComplete?.(skipped)
              }
            }
          })().finally(() => {
            inFlight.delete(task)
          })
          inFlight.add(task)
        }

        if (inFlight.size > 0) {
          await Promise.race(inFlight)
        }
      }
    } finally {
      if (inFlight.size > 0) {
        await Promise.allSettled(inFlight)
      }
    }

    const orderedNodes: Record<string, NodeRunResult> = {}
    let allPassed = true
    for (const nodeId of graph.nodeOrder) {
      const nodeResult = results.get(nodeId)
      if (!nodeResult) {
        throw new Error(`missing execution result for flow node ${nodeId}`)
      }
      orderedNodes[nodeId] = nodeResult
      if (nodeResult.status !== 'passed') {
        allPassed = false
      }
    }

    const runStatus: RunStatus = allPassed ? 'passed' : 'failed'
    const manifest: RunManifest = {
      runId,
      rootCheckpointId,
      startedAt: runStartedAt,
      finishedAt: new Date().toISOString(),
      status: runStatus,
      ...(graph.targetFilter ? { targetFilter: graph.targetFilter } : {}),
      nodeOrder: graph.nodeOrder,
      nodes: orderedNodes,
    }

    const manifestPath = await writeRunManifest(stateDir, manifest)
    await writeLatestRunPointer(stateDir, manifest)

    // Prune superseded checkpoints only after a clean passing run so a failed run never
    // wipes the previous working run's checkpoints.
    let pruneResult: PruneResult | undefined
    if (runStatus === 'passed') {
      pruneResult = await manager.pruneSupersededCheckpoints(savedCheckpointIds)
    }

    return {
      manifest,
      runDir,
      manifestPath,
      ...(pruneResult ? { pruneResult } : {}),
    }
  } finally {
    await browserAdapter?.close().catch(() => {})
    await manager.close()
  }
}
