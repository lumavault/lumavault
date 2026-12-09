import { App } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

export interface PortalConfig {
  apiUrl: string
  gatewayUrl: string
  portalUrl: string
  appUrls: Record<App.PHOTOS | App.CINEMA | App.ARCADE, string>
  allowedOrigins: string[]
}

export interface RuntimePortalConfig {
  apiUrl?: string
  gatewayUrl?: string
  portalUrl?: string
  appUrls?: {
    photos?: string
    cinema?: string
    arcade?: string
  }
}

export interface PortalEnv {
  readonly [key: string]: unknown
  readonly VITE_API_URL?: string
  readonly VITE_GATEWAY_URL?: string
  readonly VITE_PORTAL_URL?: string
  readonly VITE_PHOTOS_URL?: string
  readonly VITE_CINEMA_URL?: string
  readonly VITE_ARCADE_URL?: string
}

declare global {
  var __LUMAVAULT_CONFIG__: RuntimePortalConfig | undefined
}

const DEFAULT_API_URL = 'http://localhost:4000'
const DEFAULT_GATEWAY_URL = 'http://localhost:8080'
const DEFAULT_PORTAL_URL = 'http://localhost:3000'
const DEFAULT_PHOTOS_URL = 'http://localhost:3001'
const DEFAULT_CINEMA_URL = 'http://localhost:3002'
const DEFAULT_ARCADE_URL = 'http://localhost:3003'

function firstNonEmpty(
  runtimeValue: string | undefined,
  envValue: string | undefined,
  fallback: string,
): string {
  const fromRuntime = runtimeValue?.trim()
  if (fromRuntime) return fromRuntime
  const fromEnv = envValue?.trim()
  if (fromEnv) return fromEnv
  return fallback
}

// Runtime config from public/config.js, or injected inline by the e2e harness, wins over
// build-time values so one build serves any domain or branch port.
export function resolvePortalConfig(
  runtime: RuntimePortalConfig | undefined,
  env: PortalEnv,
): PortalConfig {
  const apiUrl = firstNonEmpty(
    runtime?.apiUrl,
    env.VITE_API_URL,
    DEFAULT_API_URL,
  )
  const gatewayUrl = firstNonEmpty(
    runtime?.gatewayUrl,
    env.VITE_GATEWAY_URL,
    DEFAULT_GATEWAY_URL,
  )
  const portalUrl = firstNonEmpty(
    runtime?.portalUrl,
    env.VITE_PORTAL_URL,
    DEFAULT_PORTAL_URL,
  )
  const photosUrl = firstNonEmpty(
    runtime?.appUrls?.photos,
    env.VITE_PHOTOS_URL,
    DEFAULT_PHOTOS_URL,
  )
  const cinemaUrl = firstNonEmpty(
    runtime?.appUrls?.cinema,
    env.VITE_CINEMA_URL,
    DEFAULT_CINEMA_URL,
  )
  const arcadeUrl = firstNonEmpty(
    runtime?.appUrls?.arcade,
    env.VITE_ARCADE_URL,
    DEFAULT_ARCADE_URL,
  )

  return {
    apiUrl,
    gatewayUrl,
    portalUrl,
    appUrls: {
      [App.PHOTOS]: photosUrl,
      [App.CINEMA]: cinemaUrl,
      [App.ARCADE]: arcadeUrl,
    },
    allowedOrigins: [portalUrl, photosUrl, cinemaUrl, arcadeUrl],
  }
}

export const portalConfig: PortalConfig = resolvePortalConfig(
  globalThis.__LUMAVAULT_CONFIG__,
  import.meta.env,
)
