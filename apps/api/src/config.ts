import { BlockList, isIP } from 'node:net'
import { z } from 'zod'

import { DEFAULT_HOST, DEFAULT_PORT, MIN_SECRET_BYTES } from './constants.js'
import { DEFAULT_MAIL_FROM } from './email/constants.js'

const secret = (isTest: boolean) =>
  z
    .string()
    .min(1)
    .refine((s) => isTest || Buffer.byteLength(s) >= MIN_SECRET_BYTES, {
      message: `must be at least ${MIN_SECRET_BYTES} bytes`,
    })

const originList = z
  .string()
  .min(1)
  .transform((s) =>
    s
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  )
  .pipe(z.array(z.url().transform((u) => new URL(u).origin)).min(1))

const optional = z
  .string()
  .optional()
  .transform((s) => (s?.trim() ? s.trim() : undefined))

// Adds one IP or CIDR subnet to the list, or returns false if it is neither.
function addProxy(list: BlockList, entry: string): boolean {
  const [ip = '', prefix, extra] = entry.split('/')
  const family = isIP(ip)
  if (family === 0 || extra !== undefined) {
    return false
  }
  const type = family === 4 ? 'ipv4' : 'ipv6'
  if (prefix === undefined) {
    list.addAddress(ip, type)
    return true
  }
  const bits = Number(prefix)
  if (!/^\d+$/.test(prefix) || bits > (family === 4 ? 32 : 128)) {
    return false
  }
  list.addSubnet(ip, bits, type)
  return true
}

// A comma list of IPs and CIDR subnets, such as 172.30.0.10 or 172.30.0.0/24. Outside
// development it is required, so a deploy behind a proxy never silently loses client addresses.
const trustedProxies = (isDevelopment: boolean) =>
  (isDevelopment
    ? optional
    : z
        .string({ error: 'required outside development' })
        .trim()
        .min(1, { error: 'required outside development' })
  ).transform((s, ctx) => {
    const list = new BlockList()
    for (const entry of (s ?? '').split(',').map((e) => e.trim())) {
      if (entry && !addProxy(list, entry)) {
        ctx.addIssue({
          code: 'custom',
          message: `not an IP address or CIDR subnet: ${entry}`,
        })
      }
    }
    return list
  })

// Only development may run without a mail server, where the mailer prints sign-in links instead.
const smtpUrl = (isDevelopment: boolean) =>
  isDevelopment
    ? optional
    : z
        .string({ error: 'required outside development' })
        .trim()
        .min(1, { error: 'required outside development' })

function schema(isTest: boolean, isDevelopment: boolean) {
  return z.object({
    HOST: z.string().trim().min(1).default(DEFAULT_HOST),
    PORT: z.coerce.number().int().min(0).max(65535).default(DEFAULT_PORT),
    DATABASE_URL: z.url(),
    LUMAVAULT_GATEWAY_URL: z.url(),
    LUMAVAULT_GATEWAY_INTERNAL_URL: z.url().optional(),
    LUMAVAULT_TICKET_SECRET: secret(isTest),
    LUMAVAULT_SERVICE_KEY: secret(isTest),
    BETTER_AUTH_SECRET: secret(isTest),
    LUMAVAULT_RELAY_SECRET: secret(isTest),
    LUMAVAULT_RELAY_URL: z.url(),
    LUMAVAULT_API_URL: z.url().optional(),
    LUMAVAULT_WEB_ORIGINS: originList,
    LUMAVAULT_PORTAL_URL: z.url(),
    LUMAVAULT_ADMIN_EMAIL: z.email().optional(),
    LUMAVAULT_COOKIE_DOMAIN: optional,
    LUMAVAULT_COOKIE_PREFIX: optional,
    SMTP_URL: smtpUrl(isDevelopment),
    LUMAVAULT_MAIL_FROM: optional,
    LUMAVAULT_TRUSTED_PROXIES: trustedProxies(isDevelopment),
    TMDB_API_KEY: optional,
    LUMAVAULT_STATUS_TOKEN: optional.pipe(secret(isTest).optional()),
  })
}

export interface Config {
  /** True when NODE_ENV is development or test. Anything else, including unset, counts as prod. */
  development: boolean
  /** Address the server listens on. Loopback by default, so other machines cannot reach it. */
  host: string
  port: number
  databaseUrl: string
  /** Public Gateway address. Signed stream and download links for browsers point here. */
  gatewayUrl: string
  /**
   * Address the API uses for its own Gateway calls, such as localhost when both run on one
   * machine. Defaults to gatewayUrl.
   */
  gatewayInternalUrl: string
  ticketSecret: string
  serviceKey: string
  authSecret: string
  /** Signs Play now relay links. Shared only with the downloader's relay, never the Gateway. */
  relaySecret: string
  /** Public address of the downloader's relay, where Play now links point. */
  relayUrl: string
  /** Public origin of this server, used for Better Auth callbacks. */
  apiUrl: string
  /** Web app origins allowed to call the API with cookies. */
  webOrigins: string[]
  portalUrl: string
  adminEmail?: string
  cookieDomain?: string
  /** Better Auth cookie prefix, set per dev stack so stacks on one host keep separate sign-ins. */
  cookiePrefix?: string
  smtpUrl?: string
  /** Sender for every email, for example "LumaVault <no-reply@example.com>". */
  mailFrom: string
  /**
   * Proxies whose X-Forwarded-For entries are believed, by IP or subnet. Empty trusts nobody, so
   * the client address is the socket peer.
   */
  trustProxy: BlockList
  /** Optional TMDB API key or read access token for Cinema catalog lookups. */
  tmdbApiKey?: string
  /** Bearer token for the NAS monitor's status checks. Unset turns those checks off. */
  statusToken?: string
}

/** Reads and checks config from the environment. Throws one error listing every problem. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const isTest = env.NODE_ENV === 'test'
  const isDevelopment = isTest || env.NODE_ENV === 'development'
  const parsed = schema(isTest, isDevelopment).safeParse(env)
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (i) => `${i.path.join('.')}: ${i.message}`,
    )
    throw new Error(`invalid config:\n  ${problems.join('\n  ')}`)
  }
  const e = parsed.data
  return {
    development: isDevelopment,
    host: e.HOST,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    gatewayUrl: e.LUMAVAULT_GATEWAY_URL,
    gatewayInternalUrl:
      e.LUMAVAULT_GATEWAY_INTERNAL_URL ?? e.LUMAVAULT_GATEWAY_URL,
    ticketSecret: e.LUMAVAULT_TICKET_SECRET,
    serviceKey: e.LUMAVAULT_SERVICE_KEY,
    authSecret: e.BETTER_AUTH_SECRET,
    relaySecret: e.LUMAVAULT_RELAY_SECRET,
    relayUrl: new URL(e.LUMAVAULT_RELAY_URL).origin,
    apiUrl: new URL(e.LUMAVAULT_API_URL ?? `http://localhost:${e.PORT}`).origin,
    webOrigins: e.LUMAVAULT_WEB_ORIGINS,
    portalUrl: e.LUMAVAULT_PORTAL_URL,
    adminEmail: e.LUMAVAULT_ADMIN_EMAIL?.toLowerCase(),
    cookieDomain: e.LUMAVAULT_COOKIE_DOMAIN,
    cookiePrefix: e.LUMAVAULT_COOKIE_PREFIX,
    smtpUrl: e.SMTP_URL,
    mailFrom: e.LUMAVAULT_MAIL_FROM ?? DEFAULT_MAIL_FROM,
    trustProxy: e.LUMAVAULT_TRUSTED_PROXIES,
    tmdbApiKey: e.TMDB_API_KEY,
    statusToken: e.LUMAVAULT_STATUS_TOKEN,
  }
}
