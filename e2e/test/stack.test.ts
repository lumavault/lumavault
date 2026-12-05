import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createForkManager,
  listManagedDatabases,
  type ForkManager,
} from '@lumavault/lumaflow'
import { DEFAULT_ADMIN_DATABASE_URL, RUNTIME_CONFIG_GLOBAL } from '#/constants'
import { createLumaVaultStack, type LumaVaultHandles } from '#/stack'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ADMIN_DB_URL = process.env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_DATABASE_URL

const DEFAULT_STACK_PORTS = new Set([8080, 4000, 3000, 1025])

interface RpcResponse<T> {
  readonly status: number
  readonly headers: Headers
  readonly body: T
}

async function callIamRpc<T>(
  apiUrl: string,
  method: string,
  payload: Record<string, unknown>,
  options: { readonly origin?: string; readonly cookie?: string } = {},
): Promise<RpcResponse<T>> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'connect-protocol-version': '1',
  }
  if (options.origin) headers.origin = options.origin
  if (options.cookie) headers.cookie = options.cookie

  const response = await fetch(
    `${apiUrl}/api/rpc/lumavault.iam.v1.IamService/${method}`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
  )
  const body = (await response.json()) as T
  return { status: response.status, headers: response.headers, body }
}

function cookieHeaderFrom(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0] ?? '')
    .filter(Boolean)
    .join('; ')
}

function parseInjectedPortalConfig(html: string): {
  apiUrl: string
  portalUrl: string
} {
  const prefix = `<script>window.${RUNTIME_CONFIG_GLOBAL}=`
  const start = html.indexOf(prefix)
  expect(start).toBeGreaterThanOrEqual(0)
  const jsonStart = start + prefix.length
  const jsonEnd = html.indexOf('</script>', jsonStart)
  expect(jsonEnd).toBeGreaterThan(jsonStart)
  return JSON.parse(html.slice(jsonStart, jsonEnd)) as {
    apiUrl: string
    portalUrl: string
  }
}

describe('LumaVault stack definition', () => {
  const testPrefix = `lf_s${process.pid % 1000}_`
  let stateDir: string
  let manager: ForkManager<LumaVaultHandles>

  beforeAll(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'lumavault-stack-'))
    const stack = createLumaVaultStack({ adminDatabaseUrl: ADMIN_DB_URL })
    manager = await createForkManager({
      stateDir,
      stack,
      dbPrefix: testPrefix,
      installSignalHandlers: false,
    })
    await manager.initRootCheckpoint('root')
  }, 180_000)

  afterAll(async () => {
    if (manager) {
      await manager.pruneSupersededCheckpoints(new Set()).catch(() => {})
      await manager.close()
    }
    if (stateDir) {
      await rm(stateDir, { recursive: true, force: true })
    }
  }, 60_000)

  it('boots three isolated empty stacks side by side on non-default ports', async () => {
    const branches = await Promise.all([
      manager.fork('root'),
      manager.fork('root'),
      manager.fork('root'),
    ])

    try {
      const seenPorts = new Set<number>()
      for (const branch of branches) {
        for (const port of Object.values(branch.ports)) {
          expect(DEFAULT_STACK_PORTS.has(port)).toBe(false)
          expect(seenPorts.has(port)).toBe(false)
          seenPorts.add(port)
        }
        expect(new URL(branch.handles.apiUrl).hostname).toBe('localhost')
        expect(new URL(branch.handles.portalUrl).hostname).toBe('localhost')
        expect(new URL(branch.handles.gatewayUrl).hostname).toBe('127.0.0.1')
      }

      await Promise.all(
        branches.map(async (branch) => {
          const [gwRes, apiRes, portalRes, spaRes, missingAssetRes, setupRes] =
            await Promise.all([
              fetch(`${branch.handles.gatewayUrl}/healthz`),
              fetch(`${branch.handles.apiUrl}/healthz`),
              fetch(`${branch.handles.portalUrl}/`),
              fetch(`${branch.handles.portalUrl}/setup`),
              fetch(`${branch.handles.portalUrl}/assets/does-not-exist.js`),
              callIamRpc<{ needsSetup?: boolean }>(
                branch.handles.apiUrl,
                'GetSetupStatus',
                {},
                { origin: branch.handles.portalUrl },
              ),
            ])

          expect(gwRes.status).toBe(200)
          expect(await gwRes.json()).toEqual({ status: 'ok' })

          expect(apiRes.status).toBe(200)
          expect(await apiRes.json()).toEqual({ status: 'ok' })

          expect(portalRes.status).toBe(200)
          const portalHtml = await portalRes.text()
          expect(parseInjectedPortalConfig(portalHtml)).toEqual({
            apiUrl: branch.handles.apiUrl,
            portalUrl: branch.handles.portalUrl,
          })
          const moduleScriptMatch =
            /<script type="module"[^>]+src="([^"]+)"/.exec(portalHtml)
          expect(moduleScriptMatch?.[1]).toBeTruthy()
          expect(
            portalHtml.indexOf(`window.${RUNTIME_CONFIG_GLOBAL}=`),
          ).toBeLessThan(portalHtml.indexOf('<script type="module"'))
          const assetRes = await fetch(
            `${branch.handles.portalUrl}${moduleScriptMatch![1]}`,
          )
          expect(assetRes.status).toBe(200)
          expect(assetRes.headers.get('content-type')).toContain(
            'application/javascript',
          )

          expect(spaRes.status).toBe(200)
          expect(parseInjectedPortalConfig(await spaRes.text())).toEqual({
            apiUrl: branch.handles.apiUrl,
            portalUrl: branch.handles.portalUrl,
          })

          expect(missingAssetRes.status).toBe(404)

          expect(setupRes.status).toBe(200)
          expect(setupRes.body.needsSetup).toBe(true)
        }),
      )
    } finally {
      await Promise.all(
        branches.map((branch) => manager.teardownBranch(branch)),
      )
    }
  }, 120_000)

  it('keeps a signed-in session valid after checkpointing and forking onto new ports', async () => {
    const setupBranch = await manager.fork('root')
    const ownerEmail = 'owner@example.com'
    const ownerPassword = 'correct horse battery staple'

    const setupRes = await callIamRpc<{
      user?: { email?: string; isSuperAdmin?: boolean }
      household?: { name?: string }
    }>(
      setupBranch.handles.apiUrl,
      'CompleteSetup',
      {
        name: 'Stack Owner',
        email: ownerEmail,
        password: ownerPassword,
        householdName: 'Test Household',
        storageLimitBytes: '0',
      },
      { origin: setupBranch.handles.portalUrl },
    )
    expect(setupRes.status).toBe(200)
    expect(setupRes.headers.get('access-control-allow-origin')).toBe(
      setupBranch.handles.portalUrl,
    )
    expect(setupRes.body.user).toMatchObject({
      email: ownerEmail,
      isSuperAdmin: true,
    })
    expect(setupRes.body.household?.name).toBe('Test Household')

    const setupCookie = cookieHeaderFrom(setupRes.headers)
    expect(setupCookie).not.toBe('')

    const signInRes = await fetch(
      `${setupBranch.handles.apiUrl}/api/auth/sign-in/email`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: setupBranch.handles.portalUrl,
        },
        body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
      },
    )
    expect(signInRes.status).toBe(200)
    const signedInCookie = cookieHeaderFrom(signInRes.headers)
    expect(signedInCookie).not.toBe('')

    const inviteRes = await callIamRpc<{ inviteUrl?: string }>(
      setupBranch.handles.apiUrl,
      'InviteMember',
      { email: 'guest@example.com', role: 'ROLE_MEMBER' },
      { origin: setupBranch.handles.portalUrl, cookie: signedInCookie },
    )
    expect(inviteRes.status).toBe(200)

    const inviteMail = await setupBranch.handles.mail.waitForMessage({
      to: 'guest@example.com',
    })
    expect(inviteMail.to).toContain('guest@example.com')
    expect(inviteMail.raw).toContain(
      `${setupBranch.handles.portalUrl}/invite/member/`,
    )

    await manager.saveCheckpoint(setupBranch, { id: 'signed-in-owner' })

    // Stopping the parent branch closes its API and Portal sockets cleanly.
    await expect(
      fetch(`${setupBranch.handles.apiUrl}/healthz`),
    ).rejects.toThrow()
    await expect(fetch(`${setupBranch.handles.portalUrl}/`)).rejects.toThrow()

    const forked = await manager.fork('signed-in-owner')
    try {
      expect(forked.handles.apiUrl).not.toBe(setupBranch.handles.apiUrl)
      expect(forked.handles.portalUrl).not.toBe(setupBranch.handles.portalUrl)
      expect(forked.handles.mail.messages()).toEqual([])

      const statusRes = await callIamRpc<{ needsSetup?: boolean }>(
        forked.handles.apiUrl,
        'GetSetupStatus',
        {},
        { origin: forked.handles.portalUrl },
      )
      expect(statusRes.status).toBe(200)
      expect(statusRes.body.needsSetup).toBeFalsy()

      const viewerRes = await callIamRpc<{
        user?: { email?: string; isSuperAdmin?: boolean }
        household?: { name?: string }
      }>(
        forked.handles.apiUrl,
        'GetViewer',
        {},
        { origin: forked.handles.portalUrl, cookie: signedInCookie },
      )
      expect(viewerRes.status).toBe(200)
      expect(viewerRes.body.user).toMatchObject({
        email: ownerEmail,
        isSuperAdmin: true,
      })
      expect(viewerRes.body.household?.name).toBe('Test Household')

      // Verify the fixed ticket secret still pairs the forked API and Gateway.
      const uploadRes = await callIamRpc<{ uploadTicket?: string }>(
        forked.handles.apiUrl,
        'PrepareUpload',
        { app: 'APP_PHOTOS', sizeBytes: '16' },
        { origin: forked.handles.portalUrl, cookie: signedInCookie },
      )
      expect(uploadRes.status).toBe(200)
      expect(uploadRes.body.uploadTicket).toBeTruthy()

      const hasChunksRes = await fetch(
        `${forked.handles.gatewayUrl}/lumavault.v1.StorageService/HasChunks`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'connect-protocol-version': '1',
            authorization: `Bearer ${uploadRes.body.uploadTicket}`,
          },
          body: JSON.stringify({ digests: [] }),
        },
      )
      expect(hasChunksRes.status).toBe(200)
    } finally {
      await manager.teardownBranch(forked)
    }
  }, 120_000)

  it('cleans up all managed databases without touching the local dev database', async () => {
    await manager.pruneSupersededCheckpoints(new Set())
    expect(await listManagedDatabases(ADMIN_DB_URL, testPrefix)).toEqual([])

    const client = new pg.Client({ connectionString: ADMIN_DB_URL })
    await client.connect()
    try {
      const res = await client.query<{ ok: number }>('select 1 as ok')
      expect(res.rows[0]?.ok).toBe(1)
    } finally {
      await client.end()
    }
  }, 60_000)
})
