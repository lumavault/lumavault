import { buildFlowGraph } from '#/runner/graph'
import type {
  FlowGraph,
  FlowTree,
  NodeRunResult,
  RunManifest,
} from '#/runner/types'
import type {
  ViewerNodeCapabilities,
  ViewerRunPayload,
  ViewerTreeNode,
} from './types'

function buildNodeCapabilities<THandles>(params: {
  readonly hasStack: boolean
  readonly node: NodeRunResult
  readonly flowNode: ReturnType<FlowGraph<THandles>['nodesById']['get']>
  readonly effectiveParentCheckpointId: string | null
  readonly checkpointsOnDisk: ReadonlySet<string>
}): ViewerNodeCapabilities {
  const {
    hasStack,
    node,
    flowNode,
    effectiveParentCheckpointId,
    checkpointsOnDisk,
  } = params

  let canOpenLive = false
  let openLiveDisabledReason: string | undefined
  if (!hasStack) {
    openLiveDisabledReason = 'Flow tree does not define a stack'
  } else if (node.status !== 'passed' || node.checkpointId === null) {
    openLiveDisabledReason = `Node status is ${node.status} and has no saved checkpoint`
  } else if (!checkpointsOnDisk.has(node.checkpointId)) {
    openLiveDisabledReason = `Checkpoint ${node.checkpointId} is no longer on disk`
  } else {
    canOpenLive = true
  }

  let canReplayFromParent = false
  let replayFromParentDisabledReason: string | undefined
  if (!hasStack) {
    replayFromParentDisabledReason = 'Flow tree does not define a stack'
  } else if (!flowNode) {
    replayFromParentDisabledReason = `Node ${node.id} is not defined in the current flow tree`
  } else if (flowNode.steps.length === 0) {
    replayFromParentDisabledReason = 'Node has no steps to replay'
  } else if (effectiveParentCheckpointId === null) {
    replayFromParentDisabledReason = 'Parent node did not produce a checkpoint'
  } else if (!checkpointsOnDisk.has(effectiveParentCheckpointId)) {
    replayFromParentDisabledReason = `Parent checkpoint ${effectiveParentCheckpointId} is no longer on disk`
  } else {
    canReplayFromParent = true
  }

  const canShowTrace = Boolean(node.artifacts.trace)
  const showTraceDisabledReason = canShowTrace
    ? undefined
    : 'No Playwright trace was recorded for this node'

  return {
    canOpenLive,
    ...(openLiveDisabledReason !== undefined ? { openLiveDisabledReason } : {}),
    canReplayFromParent,
    ...(replayFromParentDisabledReason !== undefined
      ? { replayFromParentDisabledReason }
      : {}),
    canShowTrace,
    ...(showTraceDisabledReason !== undefined
      ? { showTraceDisabledReason }
      : {}),
  }
}

function buildOrderedIds(manifest: RunManifest): string[] {
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const id of manifest.nodeOrder) {
    if (manifest.nodes[id] && !seen.has(id)) {
      seen.add(id)
      ordered.push(id)
    }
  }
  for (const id of Object.keys(manifest.nodes)) {
    if (!seen.has(id)) {
      seen.add(id)
      ordered.push(id)
    }
  }
  return ordered
}

function computeDepth(nodeId: string, manifest: RunManifest): number {
  let depth = 0
  let current = manifest.nodes[nodeId]
  const visited = new Set<string>([nodeId])
  while (current && current.parentId !== null) {
    const parent = manifest.nodes[current.parentId]
    if (!parent || visited.has(parent.id)) break
    visited.add(parent.id)
    depth += 1
    current = parent
  }
  return depth
}

export function buildViewerRunPayload<THandles>(
  manifest: RunManifest,
  tree: FlowTree<THandles>,
  checkpointsOnDisk: ReadonlySet<string>,
): ViewerRunPayload {
  const hasStack = Boolean(tree.stack)
  const graph = buildFlowGraph(tree.flows)
  const orderedIds = buildOrderedIds(manifest)

  const childrenMap = new Map<string, string[]>()
  const rootIds: string[] = []
  for (const id of orderedIds) {
    childrenMap.set(id, [])
  }
  for (const id of orderedIds) {
    const node = manifest.nodes[id]
    if (!node) continue
    if (node.parentId !== null && manifest.nodes[node.parentId]) {
      childrenMap.get(node.parentId)?.push(id)
    } else {
      rootIds.push(id)
    }
  }

  let passed = 0
  let failed = 0
  let skipped = 0
  let durationMs = 0
  const nodes: Record<string, ViewerTreeNode> = {}

  for (const id of orderedIds) {
    const node = manifest.nodes[id]
    if (!node) continue
    if (node.status === 'passed') passed += 1
    else if (node.status === 'failed') failed += 1
    else skipped += 1
    durationMs += node.durationMs

    const flowNode = graph.nodesById.get(id)
    const parentId = node.parentId ?? flowNode?.parent ?? null
    // Match resolveStepReplayTarget parent checkpoint fallback for skipped and root nodes.
    const effectiveParentCheckpointId =
      node.parentCheckpointId ??
      (parentId !== null
        ? (manifest.nodes[parentId]?.checkpointId ?? null)
        : manifest.rootCheckpointId) ??
      null

    const capabilities = buildNodeCapabilities({
      hasStack,
      node,
      flowNode,
      effectiveParentCheckpointId,
      checkpointsOnDisk,
    })

    nodes[id] = {
      ...node,
      effectiveParentCheckpointId,
      depth: computeDepth(id, manifest),
      children: childrenMap.get(id) ?? [],
      capabilities,
    }
  }

  return {
    runId: manifest.runId,
    status: manifest.status,
    startedAt: manifest.startedAt,
    finishedAt: manifest.finishedAt,
    rootCheckpointId: manifest.rootCheckpointId,
    ...(manifest.targetFilter ? { targetFilter: manifest.targetFilter } : {}),
    hasStack,
    nodeOrder: orderedIds,
    rootIds,
    nodes,
    summary: {
      total: orderedIds.length,
      passed,
      failed,
      skipped,
      durationMs,
    },
  }
}
