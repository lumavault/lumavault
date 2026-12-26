import { resolveCinemaConfig } from '#/config'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  delete globalThis.__LUMAVAULT_CONFIG__
  vi.resetModules()
})

describe('resolveCinemaConfig', () => {
  it('falls back to localhost defaults when runtime config and env vars are empty', () => {
    expect(resolveCinemaConfig(undefined, {})).toEqual({
      apiUrl: 'http://localhost:4000',
      portalUrl: 'http://localhost:3000',
      cinemaUrl: 'http://localhost:3002',
      allowedOrigins: ['http://localhost:3000', 'http://localhost:3002'],
      castAppId: '',
    })
  })

  it('uses VITE env values when runtime config sets nothing', () => {
    expect(
      resolveCinemaConfig(
        {},
        {
          VITE_API_URL: 'https://api.example.com',
          VITE_PORTAL_URL: 'https://portal.example.com',
          VITE_CINEMA_URL: 'https://cinema.example.com',
          VITE_CAST_APP_ID: 'BUILD123',
        },
      ),
    ).toEqual({
      apiUrl: 'https://api.example.com',
      portalUrl: 'https://portal.example.com',
      cinemaUrl: 'https://cinema.example.com',
      allowedOrigins: [
        'https://portal.example.com',
        'https://cinema.example.com',
      ],
      castAppId: 'BUILD123',
    })
  })

  it('prefers runtime config over VITE env values and ignores blanks', () => {
    expect(
      resolveCinemaConfig(
        {
          apiUrl: ' https://api.home.example ',
          portalUrl: '  ',
          appUrls: { cinema: 'https://cinema.home.example' },
          castAppId: ' RUNTIME1 ',
        },
        {
          VITE_API_URL: 'https://api.example.com',
          VITE_PORTAL_URL: 'https://portal.example.com',
          VITE_CINEMA_URL: 'https://cinema.example.com',
          VITE_CAST_APP_ID: 'BUILD123',
        },
      ),
    ).toEqual({
      apiUrl: 'https://api.home.example',
      portalUrl: 'https://portal.example.com',
      cinemaUrl: 'https://cinema.home.example',
      allowedOrigins: [
        'https://portal.example.com',
        'https://cinema.home.example',
      ],
      castAppId: 'RUNTIME1',
    })
  })

  it('falls back to the build-time Cast application ID when the runtime one is blank', () => {
    expect(
      resolveCinemaConfig({ castAppId: '' }, { VITE_CAST_APP_ID: 'BUILD123' })
        .castAppId,
    ).toBe('BUILD123')
  })

  it('reads globalThis.__LUMAVAULT_CONFIG__ when the module loads', async () => {
    globalThis.__LUMAVAULT_CONFIG__ = {
      apiUrl: 'https://api.home.example',
      appUrls: { cinema: 'https://cinema.home.example' },
      castAppId: 'RUNTIME1',
    }
    vi.resetModules()
    const { cinemaConfig } = await import('#/config')
    expect(cinemaConfig.apiUrl).toBe('https://api.home.example')
    expect(cinemaConfig.cinemaUrl).toBe('https://cinema.home.example')
    expect(cinemaConfig.castAppId).toBe('RUNTIME1')
  })
})
