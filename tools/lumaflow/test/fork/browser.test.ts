import {
  dehydrateOrigins,
  hydrateOrigins,
  rewriteBrowserStateOrigins,
  type BrowserStateSnapshot,
} from '#/index'
import { describe, expect, it } from 'vitest'

describe('browser origin rewriting', () => {
  it('dehydrates longest matching origins first to avoid prefix collisions', () => {
    const origins = {
      short: 'http://localhost:4100',
      long: 'http://localhost:41000',
    }
    expect(dehydrateOrigins('http://localhost:41000/home', origins)).toBe(
      '{{origin:long}}/home',
    )
    expect(dehydrateOrigins('http://localhost:4100/home', origins)).toBe(
      '{{origin:short}}/home',
    )
  })

  it('round-trips cookies, localStorage, sessionStorage, currentUrl, and passkey signCount', () => {
    const parentOrigins = {
      portal: 'http://localhost:41001',
      api: 'http://localhost:41002',
    }
    const childOrigins = {
      portal: 'http://localhost:42001',
      api: 'http://localhost:42002',
    }

    const captured: BrowserStateSnapshot = {
      currentUrl: 'http://localhost:41001/household?tab=invites',
      storageState: {
        cookies: [
          {
            name: 'better-auth.session_token',
            value: 'signed-token',
            domain: 'localhost',
            path: '/',
            expires: -1,
            httpOnly: true,
            secure: false,
            sameSite: 'Lax',
          },
        ],
        origins: [
          {
            origin: 'http://localhost:41001',
            localStorage: [{ name: 'theme', value: 'dark' }],
          },
        ],
      },
      sessionStorage: {
        'http://localhost:41001': { returnTo: '/account' },
      },
      authenticator: {
        credentials: [
          {
            credentialId: 'Y3JlZC0x',
            isResidentCredential: true,
            rpId: 'localhost',
            privateKey: 'cGtleQ==',
            userHandle: 'dXNlci0x',
            signCount: 7,
          },
        ],
      },
    }

    const portable = rewriteBrowserStateOrigins(
      captured,
      parentOrigins,
      'dehydrate',
    )
    expect(portable.currentUrl).toBe('{{origin:portal}}/household?tab=invites')
    expect(portable.storageState.origins[0]?.origin).toBe('{{origin:portal}}')
    expect(portable.sessionStorage['{{origin:portal}}']).toEqual({
      returnTo: '/account',
    })

    const restored = rewriteBrowserStateOrigins(
      portable,
      childOrigins,
      'hydrate',
    )
    expect(restored.currentUrl).toBe(
      'http://localhost:42001/household?tab=invites',
    )
    expect(restored.storageState.origins[0]?.origin).toBe(
      'http://localhost:42001',
    )
    expect(restored.storageState.cookies[0]?.domain).toBe('localhost')
    expect(restored.sessionStorage['http://localhost:42001']).toEqual({
      returnTo: '/account',
    })
    expect(restored.authenticator?.credentials[0]?.signCount).toBe(7)
    expect(
      hydrateOrigins('{{origin:api}}/api/rpc', {
        api: 'http://localhost:42002/',
      }),
    ).toBe('http://localhost:42002/api/rpc')
  })
})
