import { readdir, readFile } from 'node:fs/promises'

import { listCheckpointManifests } from '#/fork/lease'
import {
  assertRunId,
  latestRunPointerPath,
  readRunManifest,
  runsDir,
} from '#/runner/artifacts'
import { RUN_ID_PATTERN } from '#/runner/constants'
import { assertNodeId } from '#/runner/graph'
import type {
  FlowTree,
  LatestRunPointer,
  RunManifest,
} from '#/runner/types'
import { buildViewerRunPayload } from './capabilities'
import { resolveRunArtifactPath } from './files'
import type { ViewerRunPayload, ViewerRunSummary } from './types'

async function readLatestRunIdPointer(stateDir: string): Promise<string | null> {
  try {
    const raw = await readFile(latestRunPointerPath(stateDir), 'utf8')
    const parsed = JSON.parse(raw) as Partial<LatestRunPointer>
    if (
      typeof parsed.runId === 'string' &&
      RUN_ID_PATTERN.test(parsed.runId)
    ) {
      return parsed.runId
    }
    return null
  } catch {
    return null
  }
}

function isValidManifestShape(value: unknown): value is RunManifest {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<RunManifest>
  return (
    typeof candidate.runId === 'string' &&
    typeof candidate.startedAt === 'string' &&
    typeof candidate.finishedAt === 'string' &&
    Array.isArray(candidate.nodeOrder) &&
    typeof candidate.nodes === 'object' &&
    candidate.nodes !== null
  )
}

export async function listRuns(stateDir: string): Promise<ViewerRunSummary[]> {
  let entries
  try {
    entries = await readdir(runsDir(stateDir), { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }
    throw err
  }

  const latestRunId = await readLatestRunIdPointer(stateDir)
  const summaries: ViewerRunSummary[] = []

  for (const entry of entries) {
    if (!entry.isDirectory() || !RUN_ID_PATTERN.test(entry.name)) {
      continue
    }
    try {
      const manifest = await readRunManifest(stateDir, entry.name)
      if (!isValidManifestShape(manifest)) {
        continue
      }
      let passedCount = 0
      let failedCount = 0
      let skippedCount = 0
      for (const nodeId of manifest.nodeOrder) {
        const node = manifest.nodes[nodeId]
        if (!node) continue
        if (node.status === 'passed') passedCount += 1
        else if (node.status === 'failed') failedCount += 1
        else skippedCount += 1
      }
      summaries.push({
        runId: manifest.runId,
        status: manifest.status,
        startedAt: manifest.startedAt,
        finishedAt: manifest.finishedAt,
        nodeCount: manifest.nodeOrder.length,
        passedCount,
        failedCount,
        skippedCount,
        isLatest: manifest.runId === latestRunId,
      })
    } catch {
      // Ignore incomplete or unreadable run directories.
    }
  }

  summaries.sort((a, b) => {
    const byStart = b.startedAt.localeCompare(a.startedAt)
    return byStart !== 0 ? byStart : b.runId.localeCompare(a.runId)
  })
  return summaries
}

export async function readRunView<THandles = Record<string, unknown>>(
  stateDir: string,
  runId: string,
  tree: FlowTree<THandles>,
): Promise<ViewerRunPayload | null> {
  assertRunId(runId)
  let manifest: RunManifest
  try {
    manifest = await readRunManifest(stateDir, runId)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw err
  }
  if (!isValidManifestShape(manifest)) {
    return null
  }
  const manifests = await listCheckpointManifests(stateDir)
  const checkpointsOnDisk = new Set(manifests.map((item) => item.id))
  return buildViewerRunPayload(manifest, tree, checkpointsOnDisk)
}

export async function readLatestRunView<THandles = Record<string, unknown>>(
  stateDir: string,
  tree: FlowTree<THandles>,
): Promise<ViewerRunPayload | null> {
  const pointerId = await readLatestRunIdPointer(stateDir)
  if (pointerId !== null) {
    const pointed = await readRunView(stateDir, pointerId, tree)
    if (pointed !== null) {
      return pointed
    }
  }
  const runs = await listRuns(stateDir)
  const fallback = runs[0]
  if (!fallback) {
    return null
  }
  return readRunView(stateDir, fallback.runId, tree)
}

export async function readNodeA11ySnapshot(
  stateDir: string,
  runId: string,
  nodeId: string,
  captureSlug?: string,
): Promise<unknown | null> {
  assertRunId(runId)
  assertNodeId(nodeId)

  let manifest: RunManifest
  try {
    manifest = await readRunManifest(stateDir, runId)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw err
  }

  const node = manifest.nodes[nodeId]
  if (!node) {
    return null
  }

  let relPath: string | undefined
  if (captureSlug !== undefined) {
    const capture = node.captures.find((item) => item.slug === captureSlug)
    relPath = capture?.a11ySnapshot
  } else {
    relPath = node.artifacts.a11ySnapshot
  }

  if (!relPath) {
    return null
  }

  try {
    const absPath = await resolveRunArtifactPath(stateDir, runId, relPath)
    const raw = await readFile(absPath, 'utf8')
    return JSON.parse(raw) as unknown
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw err
  }
}
