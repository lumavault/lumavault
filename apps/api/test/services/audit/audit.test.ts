import { UNKNOWN_CLIENT_IP } from '#/constants.js'
import { getAuditEvents } from '#/data/iam/audit-event/get-audit-event.js'
import type { DbOrTx } from '#/db/index.js'
import { runInRequestScope } from '#/lib/logger.js'
import { clientIpKey } from '#/server/request.js'
import {
  auditActor,
  recordAudit,
  recordAuditAfter,
  SYSTEM_ACTOR,
} from '#/services/audit/index.js'
import { rpcValues } from '#test/support/context.js'
import {
  createTestDatabase,
  pushAllSchemas,
  type TestDatabase,
} from '#test/support/db.js'
import { captureLogs } from '#test/support/logs.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

let database: TestDatabase

beforeAll(async () => {
  database = await createTestDatabase()
  await pushAllSchemas(database)
})

afterAll(async () => {
  await database?.drop()
})

describe('auditActor', () => {
  it('takes the address and user agent from the request', () => {
    const values = rpcValues(new Headers({ 'user-agent': 'Portal' })).set(
      clientIpKey,
      '192.168.1.5',
    )
    expect(
      auditActor(values, { userId: 'u1', email: 'a@example.com' }),
    ).toEqual({
      actorUserId: 'u1',
      actorEmail: 'a@example.com',
      ip: '192.168.1.5',
      userAgent: 'Portal',
    })
  })

  it('stores no address when it is unknown', () => {
    const values = rpcValues().set(clientIpKey, UNKNOWN_CLIENT_IP)
    expect(
      auditActor(values, { userId: 'u1', email: 'a@example.com' }),
    ).toEqual(expect.objectContaining({ ip: null, userAgent: null }))
  })
})

describe('recordAudit', () => {
  it('stores bigints as decimal strings', async () => {
    await recordAudit(database.db, SYSTEM_ACTOR, {
      action: 'worker.run',
      after: { freedBytes: 2n ** 63n - 1n, nested: { bytes: 5n } },
    })
    const [row] = await getAuditEvents(database.db, { action: 'worker.run' })
    expect(row?.after).toEqual({
      freedBytes: '9223372036854775807',
      nested: { bytes: '5' },
    })
  })

  it('stores the request id inside a request, and none outside one', async () => {
    await runInRequestScope('audit-req-1', () =>
      recordAudit(database.db, SYSTEM_ACTOR, {
        action: 'cinema.media_file_delete',
      }),
    )
    await recordAudit(database.db, SYSTEM_ACTOR, {
      action: 'cinema.media_file_delete',
    })
    const rows = await getAuditEvents(database.db, {
      action: 'cinema.media_file_delete',
    })
    expect(rows.map((r) => r.requestId).sort()).toEqual(['audit-req-1', null])
  })
})

describe('recordAuditAfter', () => {
  it('logs a failed write instead of throwing', async () => {
    const logs = captureLogs()
    const broken = {
      insert: () => {
        throw new Error('db down')
      },
    } as unknown as DbOrTx
    await expect(
      recordAuditAfter(broken, SYSTEM_ACTOR, { action: 'auth.sign_in' }),
    ).resolves.toBeUndefined()
    expect(logs.lines('error')).toHaveLength(1)
    logs.restore()
  })
})
