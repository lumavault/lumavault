import { TtlCache } from '#/lib/tmdb/cache.js'
import { describe, expect, it } from 'vitest'

describe('TtlCache', () => {
  it('evicts the oldest entry once full', () => {
    const cache = new TtlCache<string, number>(1_000, 2, () => 0)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toEqual({ value: 2 })
    expect(cache.get('c')).toEqual({ value: 3 })
  })

  it('keeps a cached null distinct from a miss', () => {
    const cache = new TtlCache<string, number | null>(1_000, 2, () => 0)
    cache.set('a', null)
    expect(cache.get('a')).toEqual({ value: null })
    expect(cache.get('b')).toBeUndefined()
  })
})
