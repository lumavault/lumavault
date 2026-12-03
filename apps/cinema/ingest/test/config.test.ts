import { loadConfig } from '#/config.js'
import { describe, expect, it } from 'vitest'

const env = {
  LUMAVAULT_API_URL: 'http://localhost:4000',
  LUMAVAULT_GATEWAY_URL: 'http://localhost:8080',
  LUMAVAULT_INGEST_API_KEY: ' lvk_abc_secret ',
  LUMAVAULT_INGEST_DIR: '/data/ingest',
  LUMAVAULT_SUBTITLE_DIR: '/data/subtitles',
}

describe('loadConfig', () => {
  it('reads the API key from LUMAVAULT_INGEST_API_KEY', () => {
    expect(loadConfig(env).apiKey).toBe('lvk_abc_secret')
  })

  it('requires the API key', () => {
    expect(() =>
      loadConfig({ ...env, LUMAVAULT_INGEST_API_KEY: undefined }),
    ).toThrow('LUMAVAULT_INGEST_API_KEY')
  })
})
