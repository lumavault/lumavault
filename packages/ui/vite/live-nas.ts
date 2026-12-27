import { execFileSync } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { loadEnv, type Plugin, type ProxyOptions } from 'vite'

// vite --mode nas turns this on. Any other mode leaves the dev server untouched.
export const LIVE_NAS_MODE = 'nas'

// The same variable deploy/nas/compose.yaml reads, from the shell or the main checkout's .env.
const DOMAIN_ENV = 'LUMAVAULT_DOMAIN'
const DOMAIN_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i

// Every path the API serves to browsers starts with this.
const API_PATH = '/api'

// Unary Connect replies and Better Auth replies are plain JSON, and HLS playlists are text.
// Streaming Connect replies (application/connect+json) carry length prefixes, so they pass as is.
const REWRITE_CONTENT_TYPES = [
  'application/json',
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
]

const BANNER_STYLE = [
  'position:fixed',
  'top:0',
  'left:50%',
  'transform:translateX(-50%)',
  'z-index:2147483647',
  'pointer-events:none',
  'background:#dc2626',
  'color:#fff',
  'font:600 11px/1 system-ui,sans-serif',
  'letter-spacing:0.04em',
  'padding:4px 10px',
  'border-radius:0 0 6px 6px',
  'box-shadow:0 0 0 2px #dc2626',
].join(';')

export type LiveNasWebHost = 'portal' | 'cinema'

export interface LiveNasHosts {
  /** Where the proxy sends API calls. The live API itself, except in tests. */
  target: string
  /** The API's public origin, which it writes into signed playlist and image links. */
  apiOrigin: string
  /** The web app origin the API trusts, sent in place of the local one. */
  webOrigin: string
  /** The Storage Gateway, called straight from the browser since it allows any origin. */
  gatewayUrl: string
}

export function liveNasHosts(
  domain: string,
  webHost: LiveNasWebHost,
): LiveNasHosts {
  const apiOrigin = `https://api.${domain}`
  return {
    target: apiOrigin,
    apiOrigin,
    webOrigin: `https://${webHost}.${domain}`,
    gatewayUrl: `https://storage.${domain}`,
  }
}

function mainCheckoutDir(cwd: string): string {
  const gitDir = execFileSync(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd, encoding: 'utf8' },
  ).trim()
  return path.dirname(gitDir)
}

function readDomain(cwd: string): string {
  // loadEnv lets a value from the shell win over the file, and reads .env.local beside it.
  const env = loadEnv(LIVE_NAS_MODE, mainCheckoutDir(cwd), DOMAIN_ENV)
  const domain = env[DOMAIN_ENV]?.trim() ?? ''
  if (!DOMAIN_PATTERN.test(domain)) {
    throw new Error(
      `${DOMAIN_ENV} must name the NAS domain, such as example.com. Set it in the shell or in the main checkout's .env.`,
    )
  }
  return domain
}

// Drops Domain so the browser keeps the session cookie on localhost. Chromium and Firefox
// accept Secure cookies there, so Secure and the __Secure- name prefix stay.
function dropCookieDomain(cookie: string): string {
  return cookie.replace(/;\s*domain=[^;]*/i, '')
}

function isRewritable(contentType: string | undefined): boolean {
  const type = contentType?.split(';')[0]?.trim().toLowerCase() ?? ''
  return REWRITE_CONTENT_TYPES.includes(type)
}

function forwardResponse(
  hosts: LiveNasHosts,
  proxyRes: IncomingMessage,
  req: IncomingMessage,
  res: ServerResponse,
): void {
  const status = proxyRes.statusCode ?? 502
  const headers = { ...proxyRes.headers }
  const cookies = proxyRes.headers['set-cookie']
  if (cookies) headers['set-cookie'] = cookies.map(dropCookieDomain)

  if (!isRewritable(proxyRes.headers['content-type'])) {
    res.writeHead(status, headers)
    proxyRes.pipe(res)
    return
  }

  // Signed HLS playlist links point at the API host, and the API refuses hls.js fetches from
  // a localhost page, so they are pointed back through this proxy.
  const localOrigin = `http://${req.headers.host}`
  const chunks: Buffer[] = []
  proxyRes.on('data', (chunk: Buffer) => chunks.push(chunk))
  proxyRes.on('end', () => {
    const body = Buffer.from(
      Buffer.concat(chunks)
        .toString('utf8')
        .replaceAll(hosts.apiOrigin, localOrigin),
    )
    delete headers['transfer-encoding']
    headers['content-length'] = String(body.length)
    res.writeHead(status, headers)
    res.end(body)
  })
}

/** Proxy options that make the API take local calls as if they came from the real web app. */
export function liveNasApiProxy(hosts: LiveNasHosts): ProxyOptions {
  return {
    target: hosts.target,
    changeOrigin: true,
    selfHandleResponse: true,
    configure(proxy) {
      proxy.on('proxyReq', (proxyReq, req) => {
        // Plain bodies, so playlist and JSON links can be rewritten.
        proxyReq.setHeader('accept-encoding', 'identity')
        // The API refuses unlisted origins, and Better Auth checks Origin, then Referer.
        if (req.headers.origin) proxyReq.setHeader('origin', hosts.webOrigin)
        const referer = req.headers.referer
        if (referer) {
          proxyReq.setHeader(
            'referer',
            referer.replace(/^https?:\/\/[^/]+/, hosts.webOrigin),
          )
        }
      })
      proxy.on('proxyRes', (proxyRes, req, res) =>
        forwardResponse(hosts, proxyRes, req, res),
      )
    },
  }
}

/**
 * With vite --mode nas, sends API calls to the live NAS and marks every page with a banner.
 * Anything done in such a page really happens on the NAS.
 */
export function liveNas(webHost: LiveNasWebHost): Plugin {
  let hosts: LiveNasHosts | undefined
  let domain = ''
  return {
    name: 'lumavault-live-nas',
    apply: 'serve',
    config(_config, { mode }) {
      if (mode !== LIVE_NAS_MODE) return
      domain = readDomain(process.cwd())
      hosts = liveNasHosts(domain, webHost)
      return { server: { proxy: { [API_PATH]: liveNasApiProxy(hosts) } } }
    },
    configResolved(config) {
      if (!hosts) return
      config.logger.warn(
        `\n  LIVE NAS: ${API_PATH} goes to ${hosts.target}. Everything you do here really happens on the NAS.\n`,
      )
    },
    transformIndexHtml() {
      if (!hosts) return
      const runtime = { gatewayUrl: hosts.gatewayUrl }
      return [
        {
          // Runs before public/config.js, which keeps keys that are already set.
          tag: 'script',
          injectTo: 'head-prepend',
          children: `window.__LUMAVAULT_CONFIG__ = Object.assign(${JSON.stringify(runtime)}, { apiUrl: location.origin })`,
        },
        {
          tag: 'div',
          injectTo: 'body-prepend',
          attrs: { style: BANNER_STYLE, 'aria-hidden': 'true' },
          children: `LIVE NAS · ${domain}`,
        },
      ]
    },
  }
}
