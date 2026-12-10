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
    })
  })

  it('prefers runtime config over VITE env values and ignores blanks', () => {
    expect(
      resolveCinemaConfig(
        {
          apiUrl: ' https://api.home.example ',
          portalUrl: '  ',
          appUrls: { cinema: 'https://cinema.home.example' },
        },
        {
          VITE_API_URL: 'https://api.example.com',
          VITE_PORTAL_URL: 'https://portal.example.com',
          VITE_CINEMA_URL: 'https://cinema.example.com',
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
    })
  })

  it('reads globalThis.__LUMAVAULT_CONFIG__ when the module loads', async () => {
    globalThis.__LUMAVAULT_CONFIG__ = {
      apiUrl: 'https://api.home.example',
      appUrls: { cinema: 'https://cinema.home.example' },
    }
    vi.resetModules()
    const { cinemaConfig } = await import('#/config')
    expect(cinemaConfig.apiUrl).toBe('https://api.home.example')
    expect(cinemaConfig.cinemaUrl).toBe('https://cinema.home.example')
  })
})
