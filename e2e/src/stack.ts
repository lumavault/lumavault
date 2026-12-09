import { access, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  spawnService,
  stopServices,
  waitForHttpOk,
  type ManagedService,
  type StackDefinition,
} from '@lumavault/lumaflow'

import {
  API_HEALTH_PATH,
  DATABASE_NAME,
  DEFAULT_ADMIN_DATABASE_URL,
  DEFAULT_HEALTH_TIMEOUT_MS,
  GATEWAY_DIR_NAME,
  GATEWAY_HEALTH_PATH,
  PORT_NAMES,
} from './constants'
import { startPortalServer, waitForPortalReady } from './portal-server'
import {
  attachLogTail,
  buildApiEnv,
  buildGatewayEnv,
  runCheckedCommand,
  waitForProcessReady,
} from './process'
import { startSmtpServer, type MailInbox } from './smtp'

const DEFAULT_REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../..',
)

export interface LumaVaultArtifacts {
  readonly gatewayBin: string
  readonly apiDir: string
  readonly apiEntry: string
  readonly portalDistDir: string
}

export interface PrepareLumaVaultArtifactsOptions {
  readonly repoRoot?: string
  readonly skipBuild?: boolean
}

export interface LumaVaultHandles {
  readonly databaseUrl: string
  readonly gatewayUrl: string
  readonly apiUrl: string
  readonly portalUrl: string
  readonly gatewayDir: string
  readonly mail: MailInbox
}

export interface LumaVaultStackOptions {
  readonly adminDatabaseUrl?: string
  readonly repoRoot?: string
  readonly skipBuild?: boolean
  readonly healthTimeoutMs?: number
  readonly stopTimeoutMs?: number
  readonly env?: Readonly<Record<string, string | undefined>>
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function artifactPaths(repoRoot: string): LumaVaultArtifacts {
  const apiDir = join(repoRoot, 'apps', 'api')
  return {
    gatewayBin: join(repoRoot, 'bin', 'lumavault'),
    apiDir,
    apiEntry: join(apiDir, 'dist', 'index.js'),
    portalDistDir: join(repoRoot, 'apps', 'portal', 'dist'),
  }
}

export async function prepareLumaVaultArtifacts(
  options: PrepareLumaVaultArtifactsOptions = {},
): Promise<LumaVaultArtifacts> {
  const repoRoot = resolve(options.repoRoot ?? DEFAULT_REPO_ROOT)
  const paths = artifactPaths(repoRoot)

  if (options.skipBuild) {
    const required = [
      paths.gatewayBin,
      paths.apiEntry,
      join(paths.portalDistDir, 'index.html'),
    ]
    for (const target of required) {
      if (!(await fileExists(target))) {
        throw new Error(
          `missing prebuilt artifact ${target}; run prepareLumaVaultArtifacts() first`,
        )
      }
    }
    return paths
  }

  // Generate protobuf stubs and build the web SDK if a fresh checkout has not yet done so.
  if (!(await fileExists(join(repoRoot, 'core', 'gen', '.proto-stamp')))) {
    await runCheckedCommand('make', ['proto'], { cwd: repoRoot })
  }
  if (!(await fileExists(join(repoRoot, 'sdk', 'web', 'dist', 'index.js')))) {
    await runCheckedCommand(
      'pnpm',
      ['--filter', '@lumavault/sdk', 'run', 'build'],
      { cwd: repoRoot },
    )
  }

  await mkdir(join(repoRoot, 'bin'), { recursive: true })
  await Promise.all([
    runCheckedCommand(
      'go',
      ['build', '-o', 'bin/lumavault', './core/cmd/lumavault'],
      { cwd: repoRoot },
    ),
    runCheckedCommand('pnpm', ['--filter', '@lumavault/api', 'run', 'build'], {
      cwd: repoRoot,
    }),
    runCheckedCommand(
      'pnpm',
      ['--filter', '@lumavault/portal', 'run', 'build'],
      { cwd: repoRoot },
    ),
  ])

  return paths
}

// Initializes the empty root template database using the per-schema migrations.
async function initRootDatabase(
  repoRoot: string,
  databaseUrl: string,
): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: databaseUrl,
  }
  await runCheckedCommand(
    'pnpm',
    ['--filter', '@lumavault/api', 'run', 'db:migrate'],
    { cwd: repoRoot, env },
  )
}

function requireEntry<T>(
  record: Readonly<Record<string, T>>,
  key: string,
  kind: string,
): T {
  const value = record[key]
  if (value === undefined) {
    throw new Error(`missing branch ${kind} ${key}`)
  }
  return value
}

export function createLumaVaultStack(
  options: LumaVaultStackOptions = {},
): StackDefinition<LumaVaultHandles> {
  const repoRoot = resolve(options.repoRoot ?? DEFAULT_REPO_ROOT)
  const adminDatabaseUrl =
    options.adminDatabaseUrl ??
    process.env.TEST_DATABASE_URL ??
    DEFAULT_ADMIN_DATABASE_URL
  const healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS

  // Build binaries and static bundles at most once per stack instance, sharing one promise.
  let artifactsPromise: Promise<LumaVaultArtifacts> | undefined
  const ensureArtifacts = (): Promise<LumaVaultArtifacts> => {
    if (!artifactsPromise) {
      artifactsPromise = prepareLumaVaultArtifacts({
        repoRoot,
        skipBuild: options.skipBuild,
      }).catch((err) => {
        artifactsPromise = undefined
        throw err
      })
    }
    return artifactsPromise
  }

  return {
    adminDatabaseUrl,
    databases: [
      {
        name: DATABASE_NAME,
        async init(databaseUrl) {
          await Promise.all([
            ensureArtifacts(),
            initRootDatabase(repoRoot, databaseUrl),
          ])
        },
      },
    ],
    dirs: [GATEWAY_DIR_NAME],
    ports: [...PORT_NAMES],
    origins(ports) {
      const gatewayPort = requireEntry(ports, 'gateway', 'port')
      const apiPort = requireEntry(ports, 'api', 'port')
      const portalPort = requireEntry(ports, 'portal', 'port')
      return {
        gateway: `http://127.0.0.1:${gatewayPort}`,
        api: `http://localhost:${apiPort}`,
        portal: `http://localhost:${portalPort}`,
      }
    },
    async start(ctx) {
      const artifacts = await ensureArtifacts()
      const gatewayPort = requireEntry(ctx.ports, 'gateway', 'port')
      const apiPort = requireEntry(ctx.ports, 'api', 'port')
      const portalPort = requireEntry(ctx.ports, 'portal', 'port')
      const smtpPort = requireEntry(ctx.ports, 'smtp', 'port')
      const database = requireEntry(ctx.databases, DATABASE_NAME, 'database')
      const gatewayDir = requireEntry(ctx.dirs, GATEWAY_DIR_NAME, 'dir')
      const gatewayUrl = requireEntry(ctx.origins, 'gateway', 'origin')
      const apiUrl = requireEntry(ctx.origins, 'api', 'origin')
      const portalUrl = requireEntry(ctx.origins, 'portal', 'origin')
      const smtpUrl = `smtp://127.0.0.1:${smtpPort}`

      const services: ManagedService[] = []
      try {
        const smtp = await startSmtpServer(smtpPort)
        services.push(smtp.service)

        const gateway = spawnService(
          'gateway',
          artifacts.gatewayBin,
          [
            '-addr',
            `127.0.0.1:${gatewayPort}`,
            '-data-dir',
            gatewayDir,
            '-gc-interval=0',
            // No free-space reserve, so flows pass on any disk.
            '-free-space-reserve=0',
          ],
          {
            cwd: repoRoot,
            env: buildGatewayEnv(),
            stdio: ['ignore', 'pipe', 'pipe'],
            stopTimeoutMs: options.stopTimeoutMs,
          },
        )
        const gatewayLogs = attachLogTail(gateway.child)
        services.push(gateway)

        const api = spawnService(
          'api',
          process.execPath,
          ['--conditions=@lumavault/dist', 'dist/index.js'],
          {
            cwd: artifacts.apiDir,
            env: buildApiEnv({
              apiPort,
              databaseUrl: database.url,
              gatewayUrl,
              apiUrl,
              portalUrl,
              smtpUrl,
              overrides: options.env,
            }),
            stdio: ['ignore', 'pipe', 'pipe'],
            stopTimeoutMs: options.stopTimeoutMs,
          },
        )
        const apiLogs = attachLogTail(api.child)
        services.push(api)

        const portal = await startPortalServer({
          distDir: artifacts.portalDistDir,
          port: portalPort,
          runtimeConfig: { apiUrl, portalUrl },
        })
        services.push(portal)

        await Promise.all([
          waitForProcessReady('gateway', gateway.child, gatewayLogs, () =>
            waitForHttpOk(`${gatewayUrl}${GATEWAY_HEALTH_PATH}`, {
              timeoutMs: healthTimeoutMs,
            }),
          ),
          waitForProcessReady('api', api.child, apiLogs, () =>
            waitForHttpOk(`${apiUrl}${API_HEALTH_PATH}`, {
              timeoutMs: healthTimeoutMs,
            }),
          ),
          waitForPortalReady(portalUrl, apiUrl, healthTimeoutMs),
        ])

        return {
          services,
          handles: {
            databaseUrl: database.url,
            gatewayUrl,
            apiUrl,
            portalUrl,
            gatewayDir,
            mail: smtp.mail,
          },
        }
      } catch (err) {
        await stopServices(services).catch(() => {})
        throw err
      }
    },
  }
}
