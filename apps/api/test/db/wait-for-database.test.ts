import { isPostgresNotReady } from '#/db/errors.js'
import { createDatabase, pingDatabase, waitForDatabase } from '#/db/index.js'
import { withMigrationLock } from '#/db/migrate.js'
import { createTestDatabase } from '#test/support/db.js'
import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Nothing listens on port 1, so connecting is refused at once.
const UNREACHABLE_URL = 'postgres://lumavault:lumavault@127.0.0.1:1/lumavault'

const FAST = { initialDelayMs: 5, maxDelayMs: 10 }

function codeError(code: string): Error {
  return Object.assign(new Error(`failed with ${code}`), { code })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isPostgresNotReady', () => {
  it('matches errors from a Postgres that is starting, stopping, or unreachable', () => {
    for (const code of ['57P01', '57P03', 'ECONNREFUSED', 'ENOTFOUND']) {
      expect(isPostgresNotReady(codeError(code))).toBe(true)
    }
    expect(isPostgresNotReady({ cause: { code: '57P03' } })).toBe(true)
    expect(
      isPostgresNotReady(new Error('Connection terminated unexpectedly')),
    ).toBe(true)
  })

  it('rejects errors that a retry would not fix', () => {
    expect(isPostgresNotReady(codeError('28P01'))).toBe(false)
    expect(isPostgresNotReady(codeError('3D000'))).toBe(false)
    expect(isPostgresNotReady(new Error('something else'))).toBe(false)
  })
})

describe('waitForDatabase', () => {
  it('resolves at once when Postgres answers', async () => {
    const db = await createTestDatabase()
    try {
      await expect(waitForDatabase(db.pool)).resolves.toBeUndefined()
    } finally {
      await db.drop()
    }
  })

  it('retries while Postgres is starting, then resolves', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const query = vi
      .fn()
      .mockRejectedValueOnce(codeError('ECONNREFUSED'))
      .mockRejectedValueOnce(codeError('57P03'))
      .mockResolvedValueOnce({ rows: [] })
    await waitForDatabase({ query } as never, FAST)
    expect(query).toHaveBeenCalledTimes(3)
  })

  it('throws the last error once the wait runs out', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const database = createDatabase(UNREACHABLE_URL)
    try {
      await expect(
        waitForDatabase(database.pool, { ...FAST, timeoutMs: 50 }),
      ).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    } finally {
      await database.close()
    }
  })

  it('throws at once on an error a retry would not fix', async () => {
    const query = vi.fn().mockRejectedValue(codeError('28P01'))
    await expect(
      waitForDatabase({ query } as never, FAST),
    ).rejects.toMatchObject({ code: '28P01' })
    expect(query).toHaveBeenCalledTimes(1)
  })
})

describe('pingDatabase', () => {
  it('resolves when Postgres answers', async () => {
    const db = await createTestDatabase()
    try {
      await expect(pingDatabase(db.db, 1_000)).resolves.toBeUndefined()
    } finally {
      await db.drop()
    }
  })

  it('rejects when Postgres is unreachable', async () => {
    const database = createDatabase(UNREACHABLE_URL)
    try {
      await expect(pingDatabase(database.db, 1_000)).rejects.toMatchObject({
        cause: { code: 'ECONNREFUSED' },
      })
    } finally {
      await database.close()
    }
  })

  it('rejects when Postgres does not answer in time', async () => {
    const execute = vi.fn(() => new Promise(() => {}))
    await expect(pingDatabase({ execute } as never, 20)).rejects.toThrow(
      'postgres did not answer within 20ms',
    )
  })
})

describe('createDatabase', () => {
  it('cancels a statement that runs past its limit', async () => {
    const db = await createTestDatabase()
    const slow = createDatabase(db.url, { statementTimeoutMs: 100 })
    try {
      const started = Date.now()
      await expect(slow.pool.query('select pg_sleep(5)')).rejects.toMatchObject(
        { code: '57014' },
      )
      expect(Date.now() - started).toBeLessThan(2_000)
      const res = await slow.pool.query<{ ok: number }>('select 1 as ok')
      expect(res.rows[0]).toEqual({ ok: 1 })
    } finally {
      await slow.close()
      await db.drop()
    }
  })

  it('gives every session a statement and idle transaction limit', async () => {
    const db = await createTestDatabase()
    try {
      const res = await db.pool.query<{ statement: string; idle: string }>(
        "select current_setting('statement_timeout') as statement, current_setting('idle_in_transaction_session_timeout') as idle",
      )
      expect(res.rows[0]).toEqual({ statement: '30s', idle: '1min' })
    } finally {
      await db.drop()
    }
  })

  it('lifts the statement limit for migrations and restores it afterwards', async () => {
    const db = await createTestDatabase()
    try {
      const during = await withMigrationLock(db.pool, async (client) => {
        const res = await client.query<{ t: string }>(
          "select current_setting('statement_timeout') as t",
        )
        return res.rows[0]?.t
      })
      expect(during).toBe('0')
      const client = await db.pool.connect()
      try {
        const res = await client.query<{ t: string }>(
          "select current_setting('statement_timeout') as t",
        )
        expect(res.rows[0]?.t).toBe('30s')
      } finally {
        client.release()
      }
    } finally {
      await db.drop()
    }
  })

  it('logs a dropped idle connection instead of crashing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const database = createDatabase(UNREACHABLE_URL)
    try {
      database.pool.emit('error', codeError('57P01'))
      expect(error).toHaveBeenCalledWith(
        'postgres idle connection lost: failed with 57P01 (57P01)',
      )
    } finally {
      await database.close()
    }
  })
  it('keeps serving after Postgres drops its idle connections', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const db = await createTestDatabase()
    try {
      await db.db.execute(sql`select 1`)
      const killer = createDatabase(db.url)
      try {
        await killer.pool.query(
          'select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()',
        )
      } finally {
        await killer.close()
      }
      await vi.waitFor(() =>
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining('postgres idle connection lost'),
        ),
      )
      const res = await db.db.execute<{ ok: number }>(sql`select 1 as ok`)
      expect(res.rows[0]).toEqual({ ok: 1 })
    } finally {
      await db.drop()
    }
  })
})
