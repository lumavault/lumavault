import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createForkManager,
  listManagedDatabases,
  type ForkManager,
} from '@lumavault/lumaflow'
import { DATABASE_NAME, DEFAULT_ADMIN_DATABASE_URL } from '#/constants'
import {
  backdateInviteExpiry,
  detachMemberAndReopenInvite,
  getHouseholdIdByOwnerEmail,
  setHouseholdMemberLimit,
  setHouseholdMemberLimitByOwnerEmail,
} from '#/helpers/seed'
import { createLumaVaultStack, type LumaVaultHandles } from '#/stack'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ADMIN_DB_URL = process.env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_DATABASE_URL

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

function databaseUrlForName(adminUrl: string, dbName: string): string {
  const url = new URL(adminUrl)
  url.pathname = `/${dbName}`
  return url.toString()
}

async function countActiveConnections(
  adminUrl: string,
  dbName: string,
): Promise<number> {
  const client = new pg.Client({ connectionString: adminUrl })
  await client.connect()
  try {
    const res = await client.query<{ active: number }>(
      `select count(*)::int as active
       from pg_stat_activity
       where datname = $1 and pid <> pg_backend_pid()`,
      [dbName],
    )
    return res.rows[0]?.active ?? 0
  } finally {
    await client.end()
  }
}

describe('e2e seed database helpers', () => {
  const testPrefix = `lf_d${process.pid % 1000}_`
  let stateDir: string
  let manager: ForkManager<LumaVaultHandles>

  beforeAll(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'lumavault-seed-'))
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

  it('mutates expiry, household member limit, and detached member invites with zero lingering DB connections', async () => {
    const branch = await manager.fork('root')
    const ownerEmail = 'seed-owner@example.com'
    const ownerPassword = 'correct horse battery staple'
    const expiredEmail = 'seed-expired@example.com'
    const detachEmail = 'seed-detach@example.com'

    let branchCleared = false
    try {
      const setupRes = await callIamRpc<{
        household?: { id?: string }
      }>(
        branch.handles.apiUrl,
        'CompleteSetup',
        {
          name: 'Seed Owner',
          email: ownerEmail,
          password: ownerPassword,
          householdName: 'Seed Home',
        },
        { origin: branch.handles.portalUrl },
      )
      expect(setupRes.status).toBe(200)
      const expectedHouseholdId = setupRes.body.household?.id
      expect(expectedHouseholdId).toBeTruthy()

      const signInRes = await fetch(
        `${branch.handles.apiUrl}/api/auth/sign-in/email`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: branch.handles.portalUrl,
          },
          body: JSON.stringify({ email: ownerEmail, password: ownerPassword }),
        },
      )
      expect(signInRes.status).toBe(200)
      const ownerCookie = cookieHeaderFrom(signInRes.headers)

      const expiredInviteRes = await callIamRpc<{
        invite?: { id?: string }
      }>(
        branch.handles.apiUrl,
        'InviteMember',
        { email: expiredEmail, role: 'ROLE_MEMBER' },
        { origin: branch.handles.portalUrl, cookie: ownerCookie },
      )
      expect(expiredInviteRes.status).toBe(200)
      const expiredInviteId = expiredInviteRes.body.invite?.id
      expect(expiredInviteId).toBeTruthy()

      const detachInviteRes = await callIamRpc<{
        invite?: { id?: string }
      }>(
        branch.handles.apiUrl,
        'InviteMember',
        { email: detachEmail, role: 'ROLE_MEMBER' },
        { origin: branch.handles.portalUrl, cookie: ownerCookie },
      )
      expect(detachInviteRes.status).toBe(200)
      const detachInviteId = detachInviteRes.body.invite?.id
      expect(detachInviteId).toBeTruthy()

      // Lookup succeeds case-insensitively and fails cleanly for unknown owner.
      await expect(
        getHouseholdIdByOwnerEmail(
          branch.handles.databaseUrl,
          ownerEmail.toUpperCase(),
        ),
      ).resolves.toBe(expectedHouseholdId)
      await expect(
        getHouseholdIdByOwnerEmail(
          branch.handles.databaseUrl,
          'missing@example.com',
        ),
      ).rejects.toThrow('no household found')

      // Expiry backdate rejects invalid inputs and expires GetInvite.
      await expect(
        backdateInviteExpiry(
          branch.handles.databaseUrl,
          expiredInviteId!,
          new Date('invalid-date'),
        ),
      ).rejects.toThrow('valid Date')
      await expect(
        backdateInviteExpiry(branch.handles.databaseUrl, 'missing-invite-id'),
      ).rejects.toThrow('expected 1 invitation row')

      await backdateInviteExpiry(branch.handles.databaseUrl, expiredInviteId!)
      const getExpiredRes = await callIamRpc<{
        code?: string
        message?: string
      }>(
        branch.handles.apiUrl,
        'GetInvite',
        { invite: { memberInviteId: expiredInviteId } },
        { origin: branch.handles.portalUrl },
      )
      expect(getExpiredRes.status).toBe(400)
      expect(getExpiredRes.body.code).toBe('failed_precondition')
      expect(getExpiredRes.body.message).toBe('invite has expired')

      // Member limit helpers reject invalid values and enforce seatsRemaining === 0.
      await expect(
        setHouseholdMemberLimit(
          branch.handles.databaseUrl,
          expectedHouseholdId!,
          0,
        ),
      ).rejects.toThrow('integer >= 1')
      await expect(
        setHouseholdMemberLimit(
          branch.handles.databaseUrl,
          expectedHouseholdId!,
          1.5,
        ),
      ).rejects.toThrow('integer >= 1')
      await expect(
        setHouseholdMemberLimit(
          branch.handles.databaseUrl,
          'missing-household-id',
          2,
        ),
      ).rejects.toThrow('expected 1 household row')

      await setHouseholdMemberLimit(
        branch.handles.databaseUrl,
        expectedHouseholdId!,
        2,
      )
      await setHouseholdMemberLimitByOwnerEmail(
        branch.handles.databaseUrl,
        ownerEmail,
        1,
      )

      const listRes = await callIamRpc<{ seatsRemaining?: number }>(
        branch.handles.apiUrl,
        'ListMembers',
        {},
        { origin: branch.handles.portalUrl, cookie: ownerCookie },
      )
      expect(listRes.status).toBe(200)
      expect(listRes.body.seatsRemaining ?? 0).toBe(0)

      const blockedInviteRes = await callIamRpc<{
        code?: string
        message?: string
      }>(
        branch.handles.apiUrl,
        'InviteMember',
        { email: 'blocked@example.com', role: 'ROLE_MEMBER' },
        { origin: branch.handles.portalUrl, cookie: ownerCookie },
      )
      expect(blockedInviteRes.status).toBe(429)
      expect(blockedInviteRes.body.code).toBe('resource_exhausted')
      expect(blockedInviteRes.body.message).toBe('the household has no free seats')

      // Sign up detachEmail (auto-joins via Better Auth hook), test rollback, then detach.
      const memberSignUpRes = await fetch(
        `${branch.handles.apiUrl}/api/auth/sign-up/email`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: branch.handles.portalUrl,
          },
          body: JSON.stringify({
            name: 'Detach User',
            email: detachEmail,
            password: 'member horse battery staple',
          }),
        },
      )
      expect(memberSignUpRes.status).toBe(200)
      const memberCookie = cookieHeaderFrom(memberSignUpRes.headers)
      expect(memberCookie).not.toBe('')

      // Rollback check: an invalid inviteId must not delete the member row.
      await expect(
        detachMemberAndReopenInvite(
          branch.handles.databaseUrl,
          detachEmail,
          'missing-invite-id',
        ),
      ).rejects.toThrow('expected 1 invitation row')

      await detachMemberAndReopenInvite(
        branch.handles.databaseUrl,
        detachEmail,
        detachInviteId!,
      )
      await expect(
        detachMemberAndReopenInvite(
          branch.handles.databaseUrl,
          detachEmail,
          detachInviteId!,
        ),
      ).rejects.toThrow('expected 1 member row')

      const joinRes = await callIamRpc<{
        code?: string
        message?: string
      }>(
        branch.handles.apiUrl,
        'JoinHousehold',
        { invite: { memberInviteId: detachInviteId }, householdName: '' },
        { origin: branch.handles.portalUrl, cookie: memberCookie },
      )
      expect(joinRes.status).toBe(429)
      expect(joinRes.body.code).toBe('resource_exhausted')
      expect(joinRes.body.message).toBe('the household has no free seats')

      // Save a checkpoint from this branch, then verify seed helpers leave 0 open connections
      // against an isolated clone with no API server pool attached.
      await manager.saveCheckpoint(branch, { id: 'seed-snapshot' })
      branchCleared = true

      const snapshotCheckpoint = await manager.readCheckpoint('seed-snapshot')
      const templateDbName = snapshotCheckpoint.manifest.databases[DATABASE_NAME]
      expect(templateDbName).toBeTruthy()
      const isolatedDbName = `${testPrefix}isolated`

      const adminClient = new pg.Client({ connectionString: ADMIN_DB_URL })
      await adminClient.connect()
      try {
        await adminClient.query(
          `create database "${isolatedDbName}" template "${templateDbName}"`,
        )
        const isolatedDbUrl = databaseUrlForName(ADMIN_DB_URL, isolatedDbName)

        await expect(
          getHouseholdIdByOwnerEmail(isolatedDbUrl, ownerEmail),
        ).resolves.toBe(expectedHouseholdId)
        await setHouseholdMemberLimitByOwnerEmail(isolatedDbUrl, ownerEmail, 3)
        await backdateInviteExpiry(isolatedDbUrl, detachInviteId!)
        await expect(
          backdateInviteExpiry(isolatedDbUrl, 'nonexistent'),
        ).rejects.toThrow('expected 1 invitation row')

        expect(await countActiveConnections(ADMIN_DB_URL, isolatedDbName)).toBe(
          0,
        )
      } finally {
        await adminClient
          .query(`drop database if exists "${isolatedDbName}"`)
          .catch(() => {})
        await adminClient.end()
      }
    } finally {
      if (!branchCleared) {
        await manager.teardownBranch(branch)
      }
    }

    await manager.pruneSupersededCheckpoints(new Set())
    expect(await listManagedDatabases(ADMIN_DB_URL, testPrefix)).toEqual([])
  }, 180_000)
})
