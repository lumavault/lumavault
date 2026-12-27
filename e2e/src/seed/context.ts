import {
  DEFAULT_API_PORT,
  DEFAULT_GATEWAY_PORT,
  DEFAULT_MAILPIT_URL,
  DEFAULT_PORTAL_PORT,
  DEFAULT_POSTGRES_DB,
  DEFAULT_POSTGRES_PASSWORD,
  DEFAULT_POSTGRES_USER,
  DEFAULT_SERVICE_KEY,
} from './constants'
import { createMailpitMail } from './mailpit'

/** Reads the links the API emails, such as magic sign-in links. */
export interface SeedMail {
  /**
   * Runs send, then waits for a new email to recipient and returns the first match of pattern
   * in it. Emails already there before send are ignored, so an old link is never reused.
   */
  expectLink(
    recipient: string,
    pattern: RegExp,
    send: () => Promise<void>,
  ): Promise<string>
}

/** The running stack a scenario seeds, and where it reports what it did. */
export interface SeedContext {
  readonly apiUrl: string
  readonly portalUrl: string
  readonly databaseUrl: string
  readonly gatewayUrl: string
  /** Lets a scenario store objects in the Gateway, as the API does. */
  readonly serviceKey: string
  /** Set to sign in as this Super-Admin instead of the first one in Postgres. */
  readonly adminEmail?: string
  readonly mail: SeedMail
  readonly log: (line: string) => void
  /** Ends a scenario that otherwise runs until Ctrl-C. */
  readonly signal?: AbortSignal
}

export type SeedScenario = (ctx: SeedContext) => Promise<void>

/** The stack make dev runs, with the same environment and .env overrides scripts/dev.sh reads. */
export function seedContextFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SeedContext {
  const user = env.POSTGRES_USER ?? DEFAULT_POSTGRES_USER
  const password = env.POSTGRES_PASSWORD ?? DEFAULT_POSTGRES_PASSWORD
  const db = env.POSTGRES_DB ?? DEFAULT_POSTGRES_DB
  return {
    apiUrl:
      env.LUMAVAULT_API_URL ??
      `http://localhost:${env.PORT ?? DEFAULT_API_PORT}`,
    portalUrl:
      env.LUMAVAULT_PORTAL_URL ??
      `http://localhost:${env.PORTAL_PORT ?? DEFAULT_PORTAL_PORT}`,
    databaseUrl:
      env.DATABASE_URL ?? `postgres://${user}:${password}@localhost:5432/${db}`,
    gatewayUrl:
      env.LUMAVAULT_GATEWAY_URL ??
      `http://localhost:${env.GATEWAY_PORT ?? DEFAULT_GATEWAY_PORT}`,
    serviceKey: env.LUMAVAULT_SERVICE_KEY ?? DEFAULT_SERVICE_KEY,
    adminEmail: env.SEED_ADMIN_EMAIL || undefined,
    mail: createMailpitMail(env.MAILPIT_URL ?? DEFAULT_MAILPIT_URL),
    log: (line) => console.log(line),
  }
}
