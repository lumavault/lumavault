import { promises as dns, type LookupAddress } from 'node:dns'
import http, { type IncomingHttpHeaders, type IncomingMessage } from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'

import { normalizeHostname, type AddressGuard } from './address.js'
import { REDIRECT_STATUSES } from './constants.js'
import { AddonError, type AddonResolver } from './types.js'

export interface GuardedGetOptions {
  guard: AddressGuard
  resolve: AddonResolver
  timeoutMs: number
  maxResponseBytes: number
  maxRedirects: number
}

export const defaultResolver: AddonResolver = (hostname) =>
  dns.lookup(hostname, { all: true, order: 'verbatim' })

/**
 * Sends a GET that only reaches public addresses or allow-listed hosts. Every redirect
 * hop is checked again, and each socket connects to the exact address that was checked,
 * so a DNS answer cannot change between the check and the connection.
 */
export async function guardedGet(
  url: URL,
  options: GuardedGetOptions,
): Promise<Response> {
  const signal = AbortSignal.timeout(options.timeoutMs)
  let current = url

  for (let hop = 0; ; hop++) {
    const res = await requestOnce(current, options, signal)
    const status = res.statusCode ?? 0

    if (REDIRECT_STATUSES.has(status)) {
      res.resume()
      const location = res.headers.location
      if (!location) {
        throw new AddonError('unavailable', 'Add-on redirect has no location', {
          status,
        })
      }
      if (hop >= options.maxRedirects) {
        throw new AddonError(
          'unavailable',
          'Add-on redirected too many times',
          {
            status,
          },
        )
      }
      current = parseUrl(location, current)
      continue
    }

    if (status < 200 || status > 599) {
      res.resume()
      throw new AddonError('unavailable', `Add-on sent status ${status}`, {
        status,
      })
    }

    const headers = toHeaders(res.headers)
    if (status >= 300) {
      res.resume()
      return new Response(null, { status, headers })
    }
    const body = await readCapped(res, options.maxResponseBytes, signal)
    return new Response(new Uint8Array(body), { status, headers })
  }
}

/** Parses a link, relative to base when given, accepting only http and https. */
export function parseUrl(input: string, base?: URL): URL {
  let url: URL
  try {
    url = new URL(input, base)
  } catch (err) {
    throw new AddonError('invalid', 'Add-on link is not a valid URL', {
      cause: err,
    })
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AddonError('invalid', 'Add-on link must use http or https')
  }
  return url
}

function requestOnce(
  url: URL,
  options: GuardedGetOptions,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const host = normalizeHostname(url.hostname)
  const hostAllowed = options.guard.allowsHost(host)

  // Node skips the lookup hook for IP literals, so check them here.
  if (isIP(host) && !hostAllowed && !options.guard.allowsAddress(host)) {
    return Promise.reject(blockedError())
  }

  const transport = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method: 'GET',
        headers: { accept: 'application/json', 'accept-encoding': 'identity' },
        agent: false,
        lookup: isIP(host)
          ? undefined
          : guardedLookup(options.guard, options.resolve, hostAllowed),
        signal,
      },
      resolve,
    )
    req.on('error', (err) => reject(toAddonError(err, signal)))
    req.end()
  })
}

function guardedLookup(
  guard: AddressGuard,
  resolve: AddonResolver,
  hostAllowed: boolean,
): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    resolve(hostname).then(
      (addresses) => {
        const usable = addresses.filter(
          (a) =>
            (a.family === 4 || a.family === 6) &&
            (lookupOptions.family === undefined ||
              lookupOptions.family === 0 ||
              lookupOptions.family === a.family),
        )
        // Refuse the host if any answer is private, so a mixed answer cannot win a race.
        if (
          usable.length === 0 ||
          (!hostAllowed && usable.some((a) => !guard.allowsAddress(a.address)))
        ) {
          callback(blockedError(), '', 0)
          return
        }
        if (lookupOptions.all) {
          callback(null, usable as LookupAddress[])
          return
        }
        const first = usable[0] as LookupAddress
        callback(null, first.address, first.family)
      },
      (err: NodeJS.ErrnoException) => callback(err, '', 0),
    )
  }
}

async function readCapped(
  res: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const declared = Number(res.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    res.destroy()
    throw tooLargeError()
  }

  const onAbort = () => res.destroy(timeoutError())
  signal.addEventListener('abort', onAbort, { once: true })
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of res as AsyncIterable<Buffer>) {
      total += chunk.length
      if (total > maxBytes) {
        res.destroy()
        throw tooLargeError()
      }
      chunks.push(chunk)
    }
  } catch (err) {
    throw toAddonError(err, signal)
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
  return Buffer.concat(chunks)
}

function toHeaders(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(raw)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) {
        headers.append(name, item)
      }
    }
  }
  return headers
}

function toAddonError(err: unknown, signal: AbortSignal): AddonError {
  if (err instanceof AddonError) {
    return err
  }
  if (signal.aborted) {
    return timeoutError(err)
  }
  return new AddonError('unavailable', 'Add-on request failed', { cause: err })
}

function blockedError(): AddonError {
  return new AddonError('blocked', 'Add-on link points at a private address')
}

function timeoutError(cause?: unknown): AddonError {
  return new AddonError('timeout', 'Add-on took too long to respond', { cause })
}

function tooLargeError(): AddonError {
  return new AddonError('too_large', 'Add-on response is too large')
}
