import { isIP, type BlockList } from 'node:net'
import { createContextKey } from '@connectrpc/connect'
import type { Http2Bindings, HttpBindings } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { UNKNOWN_CLIENT_IP } from '#/constants.js'
import type { Context } from 'hono'

// The raw HTTP request behind each RPC, so handlers and guards can read session headers.
export const requestKey = createContextKey<Request | undefined>(undefined, {
  description: 'http request',
})

// The caller's network address, for rate limits.
export const clientIpKey = createContextKey<string>(UNKNOWN_CLIENT_IP, {
  description: 'client ip',
})

const FORWARDED_FOR = 'x-forwarded-for'

function isTrusted(ip: string, trusted: BlockList): boolean {
  const family = isIP(ip)
  return family !== 0 && trusted.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}

/**
 * The caller's address from the socket peer and X-Forwarded-For. While the hop being looked at is
 * a trusted proxy, the entry it added is believed and the walk moves one step left; the first
 * untrusted hop is the client. Anything further left came from the client and can be forged.
 */
export function resolveClientIp(
  peer: string | undefined,
  forwardedFor: string | undefined,
  trusted: BlockList,
): string {
  if (!peer) {
    return UNKNOWN_CLIENT_IP
  }
  const hops = (forwardedFor ?? '')
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
  let client = peer
  while (isTrusted(client, trusted)) {
    const next = hops.pop()
    // A malformed entry stops the walk at the last address a trusted proxy vouched for.
    if (!next || isIP(next) === 0) {
      break
    }
    client = next
  }
  return client
}

// Requests built in memory, as in tests, have no peer.
function socketPeer(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address
  } catch {
    return undefined
  }
}

/** The caller's address, for rate limits. */
export function clientIp(c: Context, trusted: BlockList): string {
  return resolveClientIp(socketPeer(c), c.req.header(FORWARDED_FOR), trusted)
}

/** Whether the socket peer is one of the trusted proxies, so headers it adds can be believed. */
export function peerIsTrusted(c: Context, trusted: BlockList): boolean {
  const peer = socketPeer(c)
  return peer !== undefined && isTrusted(peer, trusted)
}

type Fetch = (
  request: Request,
  env: HttpBindings | Http2Bindings,
) => Response | Promise<Response>

/**
 * Wraps the server's fetch so X-Forwarded-For holds only the resolved client address. Better
 * Auth reads that header for its rate limits and never sees the socket, so a forged value from a
 * caller that skipped the proxy must not reach it.
 */
export function withClientIp(fetch: Fetch, trusted: BlockList): Fetch {
  return (request, env) => {
    const ip = resolveClientIp(
      env.incoming.socket.remoteAddress,
      request.headers.get(FORWARDED_FOR) ?? undefined,
      trusted,
    )
    const headers = new Headers(request.headers)
    if (ip === UNKNOWN_CLIENT_IP) {
      headers.delete(FORWARDED_FOR)
    } else {
      headers.set(FORWARDED_FOR, ip)
    }
    return fetch(new Request(request, { headers }), env)
  }
}
