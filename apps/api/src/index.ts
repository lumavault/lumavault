// Server entry: reads config, loads modules, serves on HOST and PORT, and shuts down cleanly.
import { serve } from '@hono/node-server'
import { createAuth } from '#/auth/auth.js'
import { createDatabase, waitForDatabase } from '#/db/index.js'
import * as authTables from '#/db/schemas/auth.js'
import { createEmailService } from '#/email/emails.js'
import { createMailer } from '#/email/mailer.js'
import { createAddonClient } from '#/lib/addons/index.js'
import { rootLogger } from '#/lib/logger.js'
import { createStorageGateway } from '#/lib/storage-gateway.js'
import { createTmdbClient } from '#/lib/tmdb/index.js'
import { createApp } from '#/server/app.js'
import { installCrashHandlers } from '#/server/crash.js'
import {
  appDataHooks,
  loadModules,
  startModules,
  stopModules,
  workerDefinitions,
  type ModuleContext,
} from '#/server/modules.js'
import { withClientIp } from '#/server/request.js'
import { createWorkerRegistry } from '#/services/workers/index.js'

import { loadConfig } from './config.js'
import { SHUTDOWN_TIMEOUT_MS } from './constants.js'

installCrashHandlers()

const config = loadConfig(process.env)
const database = createDatabase(config.databaseUrl)
// Migrations run before the API starts: the migrate service on the NAS, db:migrate elsewhere.
try {
  await waitForDatabase(database.pool)
} catch (err) {
  await database.close()
  throw err
}

const mailer = createMailer({
  smtpUrl: config.smtpUrl,
  from: config.mailFrom,
  development: config.development,
})
const email = createEmailService(mailer)

const auth = createAuth({
  db: database.db,
  tables: authTables,
  secret: config.authSecret,
  baseURL: config.apiUrl,
  trustedOrigins: config.webOrigins,
  passkeyRpID: new URL(config.portalUrl).hostname,
  sendMagicLink: ({ email: to, url }) => email.sendMagicLink(to, { url }),
  sendResetPassword: ({ email: to, url }) =>
    email.sendResetPassword(to, { url }),
  cookieDomain: config.cookieDomain,
  cookiePrefix: config.cookiePrefix,
})

const gateway = createStorageGateway({
  baseUrl: config.gatewayInternalUrl,
  serviceKey: config.serviceKey,
})
const tmdb = createTmdbClient({ apiKey: config.tmdbApiKey })
const modules = await loadModules()
const ctx: ModuleContext = {
  config,
  db: database.db,
  auth,
  email,
  gateway,
  tmdb,
  addons: createAddonClient(),
  apps: appDataHooks(modules),
  workers: createWorkerRegistry(workerDefinitions(modules)),
}
const app = createApp(ctx, modules)
await startModules(modules, ctx)

const server = serve(
  {
    fetch: withClientIp(app.fetch, config.trustProxy),
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    rootLogger.info(
      { address: info.address, port: info.port, modules: modules.length },
      'api listening',
    )
  },
)

let shuttingDown = false
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return
  }
  shuttingDown = true
  rootLogger.info({ signal }, 'shutting down')
  const forceExit = setTimeout(() => {
    rootLogger.error('shutdown timed out')
    process.exit(1)
  }, SHUTDOWN_TIMEOUT_MS)
  forceExit.unref()
  try {
    await stopModules(modules)
  } catch (err) {
    rootLogger.error({ err }, 'stopping modules failed')
  }
  // close waits for open requests to finish before the pool goes away.
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await mailer.close()
  await database.close()
  process.exit(0)
}

process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
