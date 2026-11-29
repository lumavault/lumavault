export interface CinemaConfig {
  apiUrl: string
  portalUrl: string
  cinemaUrl: string
  allowedOrigins: string[]
}

const env = import.meta.env
const portalUrl = env.VITE_PORTAL_URL?.trim() || 'http://localhost:3000'
const cinemaUrl = env.VITE_CINEMA_URL?.trim() || 'http://localhost:3002'

export const cinemaConfig: CinemaConfig = {
  apiUrl: env.VITE_API_URL?.trim() || 'http://localhost:4000',
  portalUrl,
  cinemaUrl,
  allowedOrigins: [portalUrl, cinemaUrl],
}
