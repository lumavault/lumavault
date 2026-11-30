import { hydrateOrigins } from '#/fork/browser'
import { assertCheckpointId } from '#/fork/checkpoint'
import { ORIGIN_TOKEN_PREFIX, ORIGIN_TOKEN_SUFFIX } from '#/fork/constants'
import type { BrowserStateSnapshot } from '#/fork/types'
import {
  assertRunId,
  readLatestRunManifest,
  readRunManifest,
} from '#/runner/artifacts'
import { assertNodeId, buildFlowGraph } from '#/runner/graph'
import type { FlowNode, FlowTree, RunManifest } from '#/runner/types'

const UNRESOLVED_ORIGIN_PATTERN = new RegExp(
  `${escapeRegex(ORIGIN_TOKEN_PREFIX)}[^}]+${escapeRegex(ORIGIN_TOKEN_SUFFIX)}`,
)

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function isHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

async function loadManifest(
  stateDir: string,
  runId?: string,
): Promise<RunManifest> {
  if (runId !== undefined) {
    assertRunId(runId)
    return readRunManifest(stateDir, runId)
  }
  return readLatestRunManifest(stateDir)
}

export interface ResolvedJumpTarget {
  readonly checkpointId: string
  readonly nodeId?: string
}

export async function resolveJumpTarget(options: {
  readonly stateDir: string
  readonly checkpointId?: string
  readonly nodeId?: string
  readonly runId?: string
}): Promise<ResolvedJumpTarget> {
  if (options.checkpointId !== undefined) {
    assertCheckpointId(options.checkpointId)
    return {
      checkpointId: options.checkpointId,
      ...(options.nodeId !== undefined ? { nodeId: options.nodeId } : {}),
    }
  }

  if (options.nodeId === undefined) {
    throw new Error(
      'either checkpointId or nodeId is required to open a live session',
    )
  }
  assertNodeId(options.nodeId)

  const manifest = await loadManifest(options.stateDir, options.runId)
  const nodeResult = manifest.nodes[options.nodeId]
  if (!nodeResult) {
    throw new Error(
      `node "${options.nodeId}" not found in run "${manifest.runId}"`,
    )
  }
  if (!nodeResult.checkpointId) {
    throw new Error(
      `node "${options.nodeId}" in run "${manifest.runId}" has no saved checkpoint (status: ${nodeResult.status}); replay from parent instead`,
    )
  }

  assertCheckpointId(nodeResult.checkpointId)
  return {
    checkpointId: nodeResult.checkpointId,
    nodeId: options.nodeId,
  }
}

export interface ResolvedStepReplayTarget<THandles = Record<string, unknown>> {
  readonly node: FlowNode<THandles>
  readonly parentCheckpointId: string
}

export async function resolveStepReplayTarget<
  THandles = Record<string, unknown>,
>(options: {
  readonly stateDir: string
  readonly tree: FlowTree<THandles>
  readonly nodeId: string
  readonly checkpointId?: string
  readonly runId?: string
}): Promise<ResolvedStepReplayTarget<THandles>> {
  const graph = buildFlowGraph(options.tree.flows)
  const node = graph.nodesById.get(options.nodeId)
  if (!node) {
    throw new Error(`flow node "${options.nodeId}" not found in flow tree`)
  }

  if (options.checkpointId !== undefined) {
    assertCheckpointId(options.checkpointId)
    return { node, parentCheckpointId: options.checkpointId }
  }

  const manifest = await loadManifest(options.stateDir, options.runId)
  const nodeResult = manifest.nodes[options.nodeId]
  const parentCheckpointId =
    nodeResult?.parentCheckpointId ??
    (node.parent
      ? (manifest.nodes[node.parent]?.checkpointId ?? null)
      : manifest.rootCheckpointId) ??
    null

  if (!parentCheckpointId) {
    throw new Error(
      `node "${options.nodeId}" has no available parent checkpoint in run "${manifest.runId}"`,
    )
  }

  assertCheckpointId(parentCheckpointId)
  return { node, parentCheckpointId }
}

// Resolves the initial URL to open in a live session, rejecting unresolved origin tokens
// and falling back to origins.portal only for empty or about:blank URLs.
export function resolveInitialNavigationUrl(
  snapshot: BrowserStateSnapshot | undefined,
  origins: Readonly<Record<string, string>>,
): string | undefined {
  const portalUrl =
    origins.portal && isHttpUrl(origins.portal) ? origins.portal : undefined

  if (!snapshot) {
    return portalUrl
  }

  const hydratedUrl = hydrateOrigins(snapshot.currentUrl, origins).trim()
  if (UNRESOLVED_ORIGIN_PATTERN.test(hydratedUrl)) {
    throw new Error(
      `unresolved origin token in checkpoint currentUrl: ${hydratedUrl}`,
    )
  }

  if (hydratedUrl.length === 0 || hydratedUrl === 'about:blank') {
    return portalUrl
  }

  return isHttpUrl(hydratedUrl) ? hydratedUrl : undefined
}
