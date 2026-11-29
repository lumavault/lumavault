import type { Browser, BrowserContext, CDPSession, Page } from 'playwright'

import { ORIGIN_TOKEN_PREFIX, ORIGIN_TOKEN_SUFFIX } from './constants'
import type {
  BrowserStateSnapshot,
  RestoreBrowserOptions,
  RestoredBrowserSession,
  VirtualAuthenticatorCredential,
  VirtualAuthenticatorHandle,
  VirtualAuthenticatorSnapshot,
} from './types'

function normalizeOrigin(origin: string): string {
  return origin.endsWith('/') ? origin.slice(0, -1) : origin
}

export function dehydrateOrigins(
  text: string,
  origins: Readonly<Record<string, string>>,
): string {
  const entries = Object.entries(origins)
    .map(([name, origin]) => [name, normalizeOrigin(origin)] as const)
    .filter(([, origin]) => origin.length > 0)
    .sort((a, b) => b[1].length - a[1].length)

  let result = text
  for (const [name, origin] of entries) {
    result = result.replaceAll(
      origin,
      `${ORIGIN_TOKEN_PREFIX}${name}${ORIGIN_TOKEN_SUFFIX}`,
    )
  }
  return result
}

export function hydrateOrigins(
  text: string,
  origins: Readonly<Record<string, string>>,
): string {
  let result = text
  for (const [name, origin] of Object.entries(origins)) {
    result = result.replaceAll(
      `${ORIGIN_TOKEN_PREFIX}${name}${ORIGIN_TOKEN_SUFFIX}`,
      normalizeOrigin(origin),
    )
  }
  return result
}

export function rewriteBrowserStateOrigins(
  snapshot: BrowserStateSnapshot,
  origins: Readonly<Record<string, string>>,
  direction: 'dehydrate' | 'hydrate',
): BrowserStateSnapshot {
  const rewrite = direction === 'dehydrate' ? dehydrateOrigins : hydrateOrigins

  const storageState = {
    cookies: snapshot.storageState.cookies.map((cookie) => ({ ...cookie })),
    origins: snapshot.storageState.origins.map((entry) => ({
      origin: rewrite(entry.origin, origins),
      localStorage: entry.localStorage.map((item) => ({ ...item })),
    })),
  }

  const sessionStorage: Record<string, Record<string, string>> = {}
  for (const [origin, entries] of Object.entries(snapshot.sessionStorage)) {
    sessionStorage[rewrite(origin, origins)] = { ...entries }
  }

  return {
    currentUrl: rewrite(snapshot.currentUrl, origins),
    storageState,
    sessionStorage,
    ...(snapshot.authenticator
      ? {
          authenticator: {
            credentials: snapshot.authenticator.credentials.map((cred) => ({
              ...cred,
            })),
          },
        }
      : {}),
  }
}

function isHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

interface AttachedSession {
  readonly cdp: CDPSession
  readonly authenticatorId: string
}

async function attachToPage(
  context: BrowserContext,
  page: Page,
  credentials: readonly VirtualAuthenticatorCredential[],
): Promise<AttachedSession> {
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send(
    'WebAuthn.addVirtualAuthenticator',
    {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
  )
  for (const cred of credentials) {
    await cdp.send('WebAuthn.addCredential', {
      authenticatorId,
      credential: {
        credentialId: cred.credentialId,
        isResidentCredential: cred.isResidentCredential,
        rpId: cred.rpId,
        privateKey: cred.privateKey,
        ...(cred.userHandle !== undefined
          ? { userHandle: cred.userHandle }
          : {}),
        signCount: cred.signCount,
      },
    })
  }
  return { cdp, authenticatorId }
}

// Attaches a Chromium CDP virtual authenticator to the initial page and mirrors its
// credentials onto any newly opened pages in the same browser context.
export async function attachVirtualAuthenticator(
  context: BrowserContext,
  initialPage: Page,
  snapshot?: VirtualAuthenticatorSnapshot,
): Promise<VirtualAuthenticatorHandle> {
  const initialCreds = snapshot?.credentials ?? []
  const primary = await attachToPage(context, initialPage, initialCreds)
  const sessions: AttachedSession[] = [primary]

  const readLatestCredentials = async (): Promise<
    VirtualAuthenticatorCredential[]
  > => {
    for (let i = sessions.length - 1; i >= 0; i--) {
      const session = sessions[i]
      if (!session) continue
      try {
        const res = await session.cdp.send('WebAuthn.getCredentials', {
          authenticatorId: session.authenticatorId,
        })
        return res.credentials.map((cred) => ({
          credentialId: cred.credentialId,
          isResidentCredential: cred.isResidentCredential,
          rpId: cred.rpId ?? '',
          privateKey: cred.privateKey,
          ...(cred.userHandle !== undefined
            ? { userHandle: cred.userHandle }
            : {}),
          signCount: cred.signCount,
        }))
      } catch {
        // Ignore closed tabs and try an earlier active session.
      }
    }
    return initialCreds.map((cred) => ({ ...cred }))
  }

  const onPage = (newPage: Page) => {
    void (async () => {
      try {
        const creds = await readLatestCredentials()
        const attached = await attachToPage(context, newPage, creds)
        sessions.push(attached)
      } catch {
        // Ignore pages closed before CDP attachment finishes.
      }
    })()
  }
  context.on('page', onPage)

  return {
    getCredentials: readLatestCredentials,
    async detach(): Promise<void> {
      context.off('page', onPage)
      for (const session of sessions) {
        try {
          await session.cdp.send('WebAuthn.removeVirtualAuthenticator', {
            authenticatorId: session.authenticatorId,
          })
          await session.cdp.detach()
        } catch {
          // Session may already be closed when the page or context closes.
        }
      }
    },
  }
}

interface BrowserWindowGlobals {
  readonly sessionStorage: {
    readonly length: number
    key(index: number): string | null
    getItem(key: string): string | null
    setItem(key: string, value: string): void
  }
  readonly location: { readonly origin: string }
}

export async function captureBrowserState(
  context: BrowserContext,
  page: Page,
  origins: Readonly<Record<string, string>>,
  authenticator?: VirtualAuthenticatorHandle,
): Promise<BrowserStateSnapshot> {
  const storageState = await context.storageState()
  const currentUrl = page.url()
  const sessionStorage: Record<string, Record<string, string>> = {}

  for (const openPage of context.pages()) {
    const pageUrl = openPage.url()
    if (!isHttpUrl(pageUrl)) continue
    const origin = new URL(pageUrl).origin
    try {
      const entries = await openPage.evaluate(() => {
        const storage = (globalThis as unknown as BrowserWindowGlobals)
          .sessionStorage
        const out: Record<string, string> = {}
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i)
          if (key === null) continue
          const value = storage.getItem(key)
          if (value !== null) {
            out[key] = value
          }
        }
        return out
      })
      if (Object.keys(entries).length > 0) {
        sessionStorage[origin] = entries
      }
    } catch {
      // Skip pages that cannot access sessionStorage such as error pages.
    }
  }

  const credentials = authenticator
    ? await authenticator.getCredentials()
    : undefined

  return rewriteBrowserStateOrigins(
    {
      currentUrl,
      storageState,
      sessionStorage,
      ...(credentials ? { authenticator: { credentials } } : {}),
    },
    origins,
    'dehydrate',
  )
}

export async function restoreBrowserState(
  browser: Browser,
  snapshot: BrowserStateSnapshot,
  newOrigins: Readonly<Record<string, string>>,
  options: RestoreBrowserOptions = {},
): Promise<RestoredBrowserSession> {
  const hydrated = rewriteBrowserStateOrigins(snapshot, newOrigins, 'hydrate')
  const context = await browser.newContext({
    ...options.contextOptions,
    storageState: hydrated.storageState,
  })

  if (Object.keys(hydrated.sessionStorage).length > 0) {
    await context.addInitScript(
      (entriesByOrigin: Record<string, Record<string, string>>) => {
        const win = globalThis as unknown as BrowserWindowGlobals
        if (win.sessionStorage.length > 0) return
        const entries = entriesByOrigin[win.location.origin]
        if (!entries) return
        for (const [key, value] of Object.entries(entries)) {
          win.sessionStorage.setItem(key, value)
        }
      },
      hydrated.sessionStorage as Record<string, Record<string, string>>,
    )
  }

  const page = await context.newPage()
  const authenticator = hydrated.authenticator
    ? await attachVirtualAuthenticator(context, page, hydrated.authenticator)
    : undefined

  if (options.navigate !== false && isHttpUrl(hydrated.currentUrl)) {
    await page.goto(hydrated.currentUrl)
  }

  return {
    context,
    page,
    currentUrl: hydrated.currentUrl,
    ...(authenticator ? { authenticator } : {}),
  }
}
