export interface CinemaConfig {
  apiUrl: string
  portalUrl: string
  cinemaUrl: string
  allowedOrigins: string[]
  // The Google Cast application ID of this deployment's receiver. Empty turns Chromecast off.
  castAppId: string
}

// Same shape Portal reads, so the web container writes one config.js for both apps.
export interface RuntimeCinemaConfig {
  apiUrl?: string
  gatewayUrl?: string
  portalUrl?: string
  appUrls?: {
    photos?: string
    cinema?: string
    arcade?: string
  }
  castAppId?: string
}

export interface CinemaEnv {
  readonly [key: string]: unknown
  readonly VITE_API_URL?: string
  readonly VITE_PORTAL_URL?: string
  readonly VITE_CINEMA_URL?: string
  readonly VITE_CAST_APP_ID?: string
}

declare global {
  var __LUMAVAULT_CONFIG__: RuntimeCinemaConfig | undefined
}

const DEFAULT_API_URL = 'http://localhost:4000'
const DEFAULT_PORTAL_URL = 'http://localhost:3000'
const DEFAULT_CINEMA_URL = 'http://localhost:3002'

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

// Runtime config from public/config.js wins over build-time values so one build serves any domain.
export function resolveCinemaConfig(
  runtime: RuntimeCinemaConfig | undefined,
  env: CinemaEnv,
): CinemaConfig {
  const portalUrl = firstNonEmpty(
    runtime?.portalUrl,
    env.VITE_PORTAL_URL,
    DEFAULT_PORTAL_URL,
  )
  const cinemaUrl = firstNonEmpty(
    runtime?.appUrls?.cinema,
    env.VITE_CINEMA_URL,
    DEFAULT_CINEMA_URL,
  )
  return {
    apiUrl: firstNonEmpty(runtime?.apiUrl, env.VITE_API_URL, DEFAULT_API_URL),
    portalUrl,
    cinemaUrl,
    allowedOrigins: [portalUrl, cinemaUrl],
    castAppId: firstNonEmpty(runtime?.castAppId, env.VITE_CAST_APP_ID, ''),
  }
}

export const cinemaConfig: CinemaConfig = resolveCinemaConfig(
  globalThis.__LUMAVAULT_CONFIG__,
  import.meta.env,
)
