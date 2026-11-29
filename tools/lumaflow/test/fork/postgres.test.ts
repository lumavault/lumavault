import { quoteIdent } from '#/fork/postgres'
import { databaseUrlForName, DB_PREFIX, generateDatabaseName } from '#/index'
import { describe, expect, it } from 'vitest'

describe('postgres identifier and URL helpers', () => {
  it('generates unique short database names under Postgres 63-byte limit', () => {
    const first = generateDatabaseName()
    const second = generateDatabaseName()

    expect(first).not.toBe(second)
    expect(first.startsWith(DB_PREFIX)).toBe(true)
    expect(first.length).toBeLessThanOrEqual(63)
    expect(quoteIdent(first)).toBe(`"${first}"`)
  })

  it('rejects unsafe or overly long Postgres identifiers', () => {
    expect(() => quoteIdent('')).toThrow(/invalid Postgres identifier/)
    expect(() => quoteIdent('a'.repeat(64))).toThrow(
      /invalid Postgres identifier/,
    )
    expect(() => quoteIdent('lf_abc"; drop database x;--')).toThrow(
      /invalid Postgres identifier/,
    )
    expect(() => quoteIdent('1starts_with_digit')).toThrow(
      /invalid Postgres identifier/,
    )
  })

  it('replaces only the database pathname when building a branch URL', () => {
    const built = databaseUrlForName(
      'postgres://lumavault:secret@localhost:5432/lumavault?sslmode=disable',
      'lf_0123456789abcdef',
    )
    expect(built).toBe(
      'postgres://lumavault:secret@localhost:5432/lf_0123456789abcdef?sslmode=disable',
    )
  })
})
