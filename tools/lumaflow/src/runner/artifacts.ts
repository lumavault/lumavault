import { randomBytes } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { BrowserContext, Page } from 'playwright'

import { writeJsonAtomic } from '../fork/fs'
import {
  A11Y_SNAPSHOT_FILE,
  CAPTURES_SUBDIR,
  CHECKPOINT_ID_SEPARATOR,
  DEFAULT_CAPTURE_SLUG_MAX_LENGTH,
  FULL_PAGE_SCREENSHOT_FILE,
  LATEST_RUN_FILE,
  NODE_CHECKPOINT_INFIX,
  NODES_SUBDIR,
  ROOT_CHECKPOINT_SUFFIX,
  RUN_ID_PATTERN,
  RUN_MANIFEST_FILE,
  RUNS_SUBDIR,
  TRACE_FILE,
  VIEWPORT_SCREENSHOT_FILE,
} from './constants'
import type {
  CaptureArtifacts,
  LatestRunPointer,
  NodeArtifacts,
  RunManifest,
} from './types'

export function generateRunId(now: Date = new Date()): string {
  const iso = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
  const suffix = randomBytes(3).toString('hex')
  return `${iso}-${suffix}`
}

export function assertRunId(runId: string): void {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error(`invalid run id: ${runId}`)
  }
}

export function rootCheckpointIdForRun(runId: string): string {
  assertRunId(runId)
  return `${runId}${CHECKPOINT_ID_SEPARATOR}${ROOT_CHECKPOINT_SUFFIX}`
}

export function nodeCheckpointIdForRun(runId: string, nodeId: string): string {
  assertRunId(runId)
  return `${runId}${CHECKPOINT_ID_SEPARATOR}${NODE_CHECKPOINT_INFIX}${CHECKPOINT_ID_SEPARATOR}${nodeId}`
}

export function runsDir(stateDir: string): string {
  return join(stateDir, RUNS_SUBDIR)
}

export function runArtifactsDir(stateDir: string, runId: string): string {
  assertRunId(runId)
  return join(runsDir(stateDir), runId)
}

export function nodeArtifactsDir(runDir: string, nodeId: string): string {
  return join(runDir, NODES_SUBDIR, nodeId)
}

export function runManifestPath(stateDir: string, runId: string): string {
  return join(runArtifactsDir(stateDir, runId), RUN_MANIFEST_FILE)
}

export function latestRunPointerPath(stateDir: string): string {
  return join(runsDir(stateDir), LATEST_RUN_FILE)
}

export function toPosixRelative(baseDir: string, targetPath: string): string {
  return relative(baseDir, targetPath).split(sep).join('/')
}

export function slugifyLabel(label: string): string {
  const cleaned = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, DEFAULT_CAPTURE_SLUG_MAX_LENGTH)
    .replace(/-+$/g, '')
  return cleaned.length > 0 ? cleaned : 'capture'
}

export async function captureNodeEndArtifacts(
  page: Page,
  nodeDir: string,
  runDir: string,
  options: { readonly bestEffort: boolean },
): Promise<NodeArtifacts> {
  await mkdir(nodeDir, { recursive: true })
  const viewportPath = join(nodeDir, VIEWPORT_SCREENSHOT_FILE)
  const fullPagePath = join(nodeDir, FULL_PAGE_SCREENSHOT_FILE)
  const a11yPath = join(nodeDir, A11Y_SNAPSHOT_FILE)

  let viewportScreenshot: string | undefined
  let fullPageScreenshot: string | undefined
  let a11ySnapshot: string | undefined

  const runCapture = async (fn: () => Promise<void>): Promise<boolean> => {
    if (!options.bestEffort) {
      await fn()
      return true
    }
    try {
      await fn()
      return true
    } catch {
      return false
    }
  }

  if (
    await runCapture(async () => {
      await page.screenshot({ path: viewportPath, fullPage: false })
    })
  ) {
    viewportScreenshot = toPosixRelative(runDir, viewportPath)
  }

  if (
    await runCapture(async () => {
      await page.screenshot({ path: fullPagePath, fullPage: true })
    })
  ) {
    fullPageScreenshot = toPosixRelative(runDir, fullPagePath)
  }

  if (
    await runCapture(async () => {
      const snapshot = await page.ariaSnapshotJSON()
      await writeJsonAtomic(a11yPath, snapshot)
    })
  ) {
    a11ySnapshot = toPosixRelative(runDir, a11yPath)
  }

  return {
    ...(viewportScreenshot ? { viewportScreenshot } : {}),
    ...(fullPageScreenshot ? { fullPageScreenshot } : {}),
    ...(a11ySnapshot ? { a11ySnapshot } : {}),
  }
}

export async function captureMidFlow(
  page: Page,
  nodeDir: string,
  runDir: string,
  index: number,
  label: string,
): Promise<CaptureArtifacts> {
  const trimmedLabel = label.trim()
  if (trimmedLabel.length === 0) {
    throw new Error('capture label must be a non-empty string')
  }

  const slug = `${String(index).padStart(2, '0')}-${slugifyLabel(trimmedLabel)}`
  const captureDir = join(nodeDir, CAPTURES_SUBDIR, slug)
  await mkdir(captureDir, { recursive: true })

  const viewportPath = join(captureDir, VIEWPORT_SCREENSHOT_FILE)
  const fullPagePath = join(captureDir, FULL_PAGE_SCREENSHOT_FILE)
  const a11yPath = join(captureDir, A11Y_SNAPSHOT_FILE)

  await page.screenshot({ path: viewportPath, fullPage: false })
  await page.screenshot({ path: fullPagePath, fullPage: true })
  const snapshot = await page.ariaSnapshotJSON()
  await writeJsonAtomic(a11yPath, snapshot)

  return {
    label: trimmedLabel,
    slug,
    capturedAt: new Date().toISOString(),
    url: page.url(),
    viewportScreenshot: toPosixRelative(runDir, viewportPath),
    fullPageScreenshot: toPosixRelative(runDir, fullPagePath),
    a11ySnapshot: toPosixRelative(runDir, a11yPath),
  }
}

export async function saveNodeTrace(
  context: BrowserContext,
  nodeDir: string,
  runDir: string,
): Promise<string> {
  const tracePath = join(nodeDir, TRACE_FILE)
  await mkdir(nodeDir, { recursive: true })
  await context.tracing.stop({ path: tracePath })
  return toPosixRelative(runDir, tracePath)
}

export async function writeRunManifest(
  stateDir: string,
  manifest: RunManifest,
): Promise<string> {
  const filePath = runManifestPath(stateDir, manifest.runId)
  await writeJsonAtomic(filePath, manifest)
  return filePath
}

export async function writeLatestRunPointer(
  stateDir: string,
  manifest: RunManifest,
): Promise<string> {
  const pointer: LatestRunPointer = {
    runId: manifest.runId,
    status: manifest.status,
    finishedAt: manifest.finishedAt,
    manifestPath: `${manifest.runId}/${RUN_MANIFEST_FILE}`,
  }
  const filePath = latestRunPointerPath(stateDir)
  await writeJsonAtomic(filePath, pointer)
  return filePath
}

export async function readRunManifest(
  stateDir: string,
  runId: string,
): Promise<RunManifest> {
  const raw = await readFile(runManifestPath(stateDir, runId), 'utf8')
  return JSON.parse(raw) as RunManifest
}

export async function readLatestRunManifest(
  stateDir: string,
): Promise<RunManifest> {
  const rawPointer = await readFile(latestRunPointerPath(stateDir), 'utf8')
  const pointer = JSON.parse(rawPointer) as LatestRunPointer
  return readRunManifest(stateDir, pointer.runId)
}
