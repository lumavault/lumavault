import { resolve } from 'node:path'

export const DEFAULT_VIEWER_HOST = '127.0.0.1'
export const DEFAULT_VIEWER_PORT = 4321

export const VIEWER_USAGE =
  'usage: lumaflow ui <entry-file> [--state-dir <dir>] [--port <n>] [--no-open]'

export const SSE_KEEPALIVE_MS = 15_000
export const MAX_JSON_BODY_BYTES = 65_536
export const TRACE_STOP_TIMEOUT_MS = 2_000

export const VIEWER_PUBLIC_DIR = resolve(import.meta.dirname, 'public')

export const STATIC_MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.zip': 'application/zip',
}
