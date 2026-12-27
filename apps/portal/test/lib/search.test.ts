import { parseSearch, stringifySearch } from '#/lib/search'
import { describe, expect, it } from 'vitest'

describe('Portal search params', () => {
  it.each(['234567', '2345E6', 'true', 'null', '"AB23CD"'])(
    'reads %s as the same text',
    (value) => {
      const query = `?code=${encodeURIComponent(value)}`
      expect(parseSearch(query)).toEqual({ code: value })
    },
  )

  it.each(['234567', '2345E6', 'true'])(
    'writes %s without adding quotes',
    (value) => {
      expect(stringifySearch({ code: value })).toBe(`?code=${value}`)
    },
  )

  it('encodes a path and leaves out missing values', () => {
    expect(
      stringifySearch({ returnTo: '/pair?code=234567', app: undefined }),
    ).toBe('?returnTo=%2Fpair%3Fcode%3D234567')
    expect(stringifySearch({})).toBe('')
  })
})
