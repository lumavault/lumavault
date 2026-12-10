import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { RPC_PERMISSIONS } from '#/auth/constants.js'
import {
  callerRole,
  hasUserRole,
  isHouseholdRole,
  roleMayCall,
  rpcPermission,
} from '#/auth/role-checks.js'
import { downloaderRole, householdAccess } from '#/auth/roles.js'
import type { Viewer } from '#/server/context.js'
import { describe, expect, it } from 'vitest'

describe('isHouseholdRole', () => {
  it('accepts only the three household roles', () => {
    expect(['owner', 'admin', 'member'].every(isHouseholdRole)).toBe(true)
    expect(isHouseholdRole('superuser')).toBe(false)
    expect(isHouseholdRole('')).toBe(false)
    expect(isHouseholdRole('Owner')).toBe(false)
  })
})

describe('hasUserRole', () => {
  it('finds a role in the comma-separated list the admin plugin stores', () => {
    expect(hasUserRole('admin', 'admin')).toBe(true)
    expect(hasUserRole('user, admin', 'admin')).toBe(true)
    expect(hasUserRole('user', 'admin')).toBe(false)
  })

  it('does not match part of another role', () => {
    expect(hasUserRole('administrator', 'admin')).toBe(false)
  })

  it('treats a missing role as none', () => {
    expect(hasUserRole(null, 'admin')).toBe(false)
    expect(hasUserRole(undefined, 'user')).toBe(false)
  })
})

const viewer = (overrides: Partial<Viewer>): Viewer => ({
  userId: 'u1',
  name: 'Root',
  email: 'root@example.com',
  isSuperAdmin: true,
  authMethod: 'session',
  apiKeyKind: null,
  ...overrides,
})

describe('callerRole', () => {
  it('gives a Downloader key the downloader role', () => {
    expect(
      callerRole(viewer({ authMethod: 'api-key', apiKeyKind: 'downloader' })),
    ).toBe(downloaderRole)
  })

  it('gives sessions and Super-Admin keys no role yet, so their guards decide', () => {
    expect(callerRole(viewer({}))).toBeNull()
    expect(
      callerRole(viewer({ authMethod: 'api-key', apiKeyKind: 'super_admin' })),
    ).toBeNull()
  })
})

describe('roleMayCall', () => {
  it('lets the downloader role call every RPC that declares a permission', () => {
    for (const [method] of RPC_PERMISSIONS) {
      expect([method.name, roleMayCall(downloaderRole, method)]).toEqual([
        method.name,
        true,
      ])
    }
  })

  it('refuses an RPC without a declared permission', () => {
    expect(rpcPermission(CinemaSourcesService.method.listDownloadJobs)).toBe(
      undefined,
    )
    expect(
      roleMayCall(downloaderRole, CinemaSourcesService.method.listDownloadJobs),
    ).toBe(false)
  })

  it('refuses an RPC whose permission the role lacks', () => {
    const claimOnly = householdAccess.newRole({ downloadJob: ['claim'] })
    expect(
      roleMayCall(claimOnly, CinemaSourcesService.method.claimDownloadJob),
    ).toBe(true)
    expect(
      roleMayCall(claimOnly, CinemaSourcesService.method.finishDownloadJob),
    ).toBe(false)
    expect(roleMayCall(claimOnly, IamService.method.prepareUpload)).toBe(false)
  })
})
