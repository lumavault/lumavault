import { readFile, realpath, stat } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'

import { assertRunId, runArtifactsDir } from '#/runner/artifacts'
import { STATIC_MIME_TYPES } from './constants'

export class ViewerPathError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode: number = 400) {
    super(message)
    this.name = 'ViewerPathError'
    this.statusCode = statusCode
  }
}

function isInsideBase(baseReal: string, candidateReal: string): boolean {
  const rel = relative(baseReal, candidateReal)
  return (
    rel.length > 0 &&
    rel !== '..' &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  )
}

function validateRelativeSegments(requestedPath: string): void {
  if (requestedPath.length === 0) {
    throw new ViewerPathError('file path must not be empty', 400)
  }
  if (requestedPath.includes('\0') || requestedPath.includes('\\')) {
    throw new ViewerPathError('invalid character in file path', 400)
  }
  if (isAbsolute(requestedPath)) {
    throw new ViewerPathError('absolute paths are not allowed', 403)
  }
  const segments = requestedPath.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new ViewerPathError('invalid path segment', 403)
    }
  }
}

export async function resolveSafeChildPath(
  baseDir: string,
  requestedPath: string,
): Promise<string> {
  validateRelativeSegments(requestedPath)

  const baseReal = await realpath(baseDir)
  const candidate = resolve(baseReal, requestedPath)
  if (!isInsideBase(baseReal, candidate)) {
    throw new ViewerPathError('path escapes base directory', 403)
  }

  const targetReal = await realpath(candidate)
  if (!isInsideBase(baseReal, targetReal)) {
    throw new ViewerPathError('symlink target escapes base directory', 403)
  }

  const info = await stat(targetReal)
  if (!info.isFile()) {
    throw new ViewerPathError('requested path is not a regular file', 404)
  }

  return targetReal
}

export async function resolveRunArtifactPath(
  stateDir: string,
  runId: string,
  relPath: string,
): Promise<string> {
  try {
    assertRunId(runId)
  } catch (err) {
    throw new ViewerPathError(
      err instanceof Error ? err.message : String(err),
      400,
    )
  }
  return resolveSafeChildPath(runArtifactsDir(stateDir, runId), relPath)
}

export function getStaticMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  return STATIC_MIME_TYPES[ext] ?? 'application/octet-stream'
}

export function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.byteLength),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  })
  res.end(body)
}

export async function serveStaticFile(
  res: ServerResponse,
  filePath: string,
  method: string = 'GET',
): Promise<void> {
  const content = await readFile(filePath)
  const mimeType = getStaticMimeType(filePath)
  res.writeHead(200, {
    'content-type': mimeType,
    'content-length': String(content.byteLength),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  })
  if (method === 'HEAD') {
    res.end()
    return
  }
  res.end(content)
}
