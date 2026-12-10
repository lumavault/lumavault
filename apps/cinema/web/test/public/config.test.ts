import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  resolve(import.meta.dirname, '../../public/config.js'),
  'utf8',
)

function runConfigScript(win: { __LUMAVAULT_CONFIG__?: unknown }) {
  new Function('window', source)(win)
  return win.__LUMAVAULT_CONFIG__
}

describe('public/config.js', () => {
  it('sets no values so build-time URLs apply', () => {
    expect(runConfigScript({})).toEqual({})
  })

  it('keeps config injected inline before it', () => {
    const inline = {
      apiUrl: 'http://localhost:5400',
      appUrls: { cinema: 'http://localhost:5402' },
    }
    expect(runConfigScript({ __LUMAVAULT_CONFIG__: inline })).toEqual(inline)
  })
})
