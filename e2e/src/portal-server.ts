import { readFile, stat } from 'node:fs/promises'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import { waitForHttpOk, type ManagedService } from '@lumavault/lumaflow'

import { RUNTIME_CONFIG_GLOBAL } from './constants'

export interface PortalRuntimeConfig {
  readonly apiUrl: string
  readonly portalUrl: string
  readonly appUrls?: {
    readonly photos?: string
    readonly cinema?: string
    readonly arcade?: string
  }
}

export interface StartPortalServerOptions {
  readonly distDir: string
  readonly port: number
  readonly runtimeConfig: PortalRuntimeConfig
}

const STATIC_MIME_TYPES = new Map<string, string>([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'application/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.wasm', 'application/wasm'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
])

const HEAD_TAG_PATTERN = /<head(?:\s[^>]*)?>/i

function serializeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
}

export function injectRuntimeConfig(
  rawHtml: string,
  runtimeConfig: PortalRuntimeConfig,
): string {
  if (!HEAD_TAG_PATTERN.test(rawHtml)) {
    throw new Error('portal index.html is missing a <head> tag')
  }
  const scriptTag = `<script>window.${RUNTIME_CONFIG_GLOBAL}=${serializeInlineJson(runtimeConfig)}</script>`
  return rawHtml.replace(HEAD_TAG_PATTERN, (match) => `${match}${scriptTag}`)
}

function sendBody(
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  contentType: string,
  body: Buffer,
): void {
  res.writeHead(statusCode, {
    'content-type': contentType,
    'content-length': body.byteLength,
    'cache-control': 'no-store',
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  res.end(body)
}

function isAssetPath(pathname: string): boolean {
  if (pathname.startsWith('/assets/')) return true
  const ext = extname(pathname).toLowerCase()
  return ext.length > 0 && STATIC_MIME_TYPES.has(ext)
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  rootDir: string,
  injectedIndex: Buffer,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD' })
    res.end()
    return
  }

  let pathname: string
  try {
    const parsed = new URL(req.url ?? '/', 'http://localhost')
    pathname = decodeURIComponent(parsed.pathname)
  } catch {
    res.writeHead(400)
    res.end('bad request')
    return
  }

  if (pathname.includes('\0')) {
    res.writeHead(400)
    res.end('bad request')
    return
  }

  if (pathname === '/' || pathname === '/index.html') {
    sendBody(req, res, 200, 'text/html; charset=utf-8', injectedIndex)
    return
  }

  const candidate = resolve(rootDir, `.${pathname}`)
  if (candidate !== rootDir && !candidate.startsWith(`${rootDir}${sep}`)) {
    res.writeHead(403)
    res.end('forbidden')
    return
  }

  try {
    const info = await stat(candidate)
    if (info.isFile()) {
      const content = await readFile(candidate)
      const mimeType =
        STATIC_MIME_TYPES.get(extname(candidate).toLowerCase()) ??
        'application/octet-stream'
      sendBody(req, res, 200, mimeType, content)
      return
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw err
    }
  }

  if (isAssetPath(pathname)) {
    res.writeHead(404)
    res.end('not found')
    return
  }

  // Client-side SPA routes fall back to index.html with the branch runtime config.
  sendBody(req, res, 200, 'text/html; charset=utf-8', injectedIndex)
}

export async function startPortalServer(
  options: StartPortalServerOptions,
): Promise<ManagedService> {
  const rootDir = resolve(options.distDir)
  const rawHtml = await readFile(join(rootDir, 'index.html'), 'utf8')
  const injectedIndex = Buffer.from(
    injectRuntimeConfig(rawHtml, options.runtimeConfig),
    'utf8',
  )

  const server = createServer((req, res) => {
    void handleRequest(req, res, rootDir, injectedIndex).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500)
      }
      res.end(err instanceof Error ? err.message : String(err))
    })
  })

  await new Promise<void>((resolveReady, rejectReady) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      rejectReady(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolveReady()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(options.port, '127.0.0.1')
  })

  let stopPromise: Promise<void> | undefined
  return {
    name: 'portal',
    stop(): Promise<void> {
      if (stopPromise) return stopPromise
      stopPromise = new Promise<void>((resolveClosed) => {
        server.close(() => resolveClosed())
        server.closeIdleConnections()
        server.closeAllConnections()
      })
      return stopPromise
    },
  }
}

export async function waitForPortalReady(
  portalUrl: string,
  expectedApiUrl: string,
  timeoutMs: number,
): Promise<void> {
  await waitForHttpOk(`${portalUrl}/`, { timeoutMs })
  const response = await fetch(`${portalUrl}/`)
  if (!response.ok) {
    throw new Error(`portal returned HTTP ${response.status}`)
  }
  const html = await response.text()
  const marker = `window.${RUNTIME_CONFIG_GLOBAL}=`
  if (
    !html.includes(marker) ||
    !html.includes(expectedApiUrl) ||
    !html.includes(portalUrl)
  ) {
    throw new Error(
      `portal response did not include injected runtime config for ${portalUrl}`,
    )
  }
}
