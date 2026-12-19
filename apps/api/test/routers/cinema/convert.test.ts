import type { Config } from '#/config.js'
import { createArtUrlSigner } from '#/routers/cinema/convert.js'
import { ART_URL_WINDOW_MS } from '#/routers/cinema/constants.js'
import { describe, expect, it } from 'vitest'

const ctx = {
  config: {
    gatewayUrl: 'https://gateway.example.test',
    ticketSecret: 'test-ticket-secret-that-is-32-bytes-or-more',
  } as Config,
}

const WINDOW_START = Date.UTC(2026, 0, 1, 10)

function signAt(time: number, objectId: string | null = 'object-1') {
  return createArtUrlSigner(ctx, () => time)(objectId)
}

describe('createArtUrlSigner', () => {
  it('keeps the same URL for an image within one window', () => {
    const first = signAt(WINDOW_START)
    expect(first).toContain('object-1')
    expect(signAt(WINDOW_START + ART_URL_WINDOW_MS - 1)).toBe(first)
  })

  it('signs a new URL once the window rolls over', () => {
    expect(signAt(WINDOW_START + ART_URL_WINDOW_MS)).not.toBe(
      signAt(WINDOW_START),
    )
  })

  it('returns empty when there is no stored art', () => {
    expect(signAt(WINDOW_START, null)).toBe('')
  })
})
