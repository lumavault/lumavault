import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { resolvePortalConfig } from '#/config'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  delete globalThis.__LUMAVAULT_CONFIG__
  vi.resetModules()
})

describe('resolvePortalConfig', () => {
  it('falls back to localhost defaults when runtime config and env vars are empty', () => {
    expect(resolvePortalConfig(undefined, {})).toEqual({
      apiUrl: 'http://localhost:4000',
      gatewayUrl: 'http://localhost:8080',
      portalUrl: 'http://localhost:3000',
      appUrls: {
        [App.PHOTOS]: 'http://localhost:3001',
        [App.CINEMA]: 'http://localhost:3002',
        [App.ARCADE]: 'http://localhost:3003',
      },
      allowedOrigins: [
        'http://localhost:3000',
        'http://localhost:3001',
        'http://localhost:3002',
        'http://localhost:3003',
      ],
      devTools: false,
    })
  })

  it('uses VITE env values when runtime config is not injected', () => {
    expect(
      resolvePortalConfig(undefined, {
        VITE_API_URL: 'https://api.example.com',
        VITE_GATEWAY_URL: 'https://gateway.example.com',
        VITE_PORTAL_URL: 'https://portal.example.com',
        VITE_PHOTOS_URL: 'https://photos.example.com',
        VITE_CINEMA_URL: 'https://cinema.example.com',
        VITE_ARCADE_URL: 'https://arcade.example.com',
      }),
    ).toEqual({
      apiUrl: 'https://api.example.com',
      gatewayUrl: 'https://gateway.example.com',
      portalUrl: 'https://portal.example.com',
      appUrls: {
        [App.PHOTOS]: 'https://photos.example.com',
        [App.CINEMA]: 'https://cinema.example.com',
        [App.ARCADE]: 'https://arcade.example.com',
      },
      allowedOrigins: [
        'https://portal.example.com',
        'https://photos.example.com',
        'https://cinema.example.com',
        'https://arcade.example.com',
      ],
      devTools: false,
    })
  })

  it('prefers injected runtime config over VITE env values and updates allowedOrigins', () => {
    expect(
      resolvePortalConfig(
        {
          apiUrl: ' http://localhost:5100 ',
          gatewayUrl: 'http://localhost:5180',
          portalUrl: 'http://localhost:5200',
          appUrls: {
            photos: 'http://localhost:5201',
          },
        },
        {
          VITE_API_URL: 'https://api.example.com',
          VITE_GATEWAY_URL: 'https://gateway.example.com',
          VITE_PORTAL_URL: 'https://portal.example.com',
          VITE_PHOTOS_URL: 'https://photos.example.com',
          VITE_CINEMA_URL: 'https://cinema.example.com',
        },
      ),
    ).toEqual({
      apiUrl: 'http://localhost:5100',
      gatewayUrl: 'http://localhost:5180',
      portalUrl: 'http://localhost:5200',
      appUrls: {
        [App.PHOTOS]: 'http://localhost:5201',
        [App.CINEMA]: 'https://cinema.example.com',
        [App.ARCADE]: 'http://localhost:3003',
      },
      allowedOrigins: [
        'http://localhost:5200',
        'http://localhost:5201',
        'https://cinema.example.com',
        'http://localhost:3003',
      ],
      devTools: false,
    })
  })

  it('ignores blank runtime strings and falls back to env and defaults', () => {
    expect(
      resolvePortalConfig(
        {
          apiUrl: '   ',
          portalUrl: '',
          appUrls: { cinema: '  ' },
        },
        {
          VITE_API_URL: 'http://localhost:4100',
        },
      ),
    ).toMatchObject({
      apiUrl: 'http://localhost:4100',
      portalUrl: 'http://localhost:3000',
      appUrls: {
        [App.CINEMA]: 'http://localhost:3002',
      },
    })
  })

  it('reads globalThis.__LUMAVAULT_CONFIG__ when the module loads', async () => {
    globalThis.__LUMAVAULT_CONFIG__ = {
      apiUrl: 'http://localhost:5400',
      portalUrl: 'http://localhost:5300',
    }
    vi.resetModules()
    const { portalConfig } = await import('#/config')
    expect(portalConfig.apiUrl).toBe('http://localhost:5400')
    expect(portalConfig.portalUrl).toBe('http://localhost:5300')
    expect(portalConfig.allowedOrigins[0]).toBe('http://localhost:5300')
  })

  it('enables devTools only in Vite dev mode or when explicitly set', () => {
    expect(resolvePortalConfig(undefined, { DEV: true }).devTools).toBe(true)
    expect(resolvePortalConfig(undefined, { DEV: false }).devTools).toBe(false)
    expect(
      resolvePortalConfig(undefined, { DEV: true, VITE_DEV_TOOLS: 'false' })
        .devTools,
    ).toBe(false)
    expect(
      resolvePortalConfig(
        { devTools: false },
        { DEV: true, VITE_DEV_TOOLS: 'true' },
      ).devTools,
    ).toBe(false)
  })
})
