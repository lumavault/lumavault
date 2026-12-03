import { spawn, type ChildProcess } from 'node:child_process'

import {
  AMBIENT_API_ENV_TO_CLEAR,
  AMBIENT_GATEWAY_ENV_TO_CLEAR,
  FLOW_BETTER_AUTH_SECRET,
  FLOW_RELAY_SECRET,
  FLOW_RELAY_URL,
  FLOW_SERVICE_KEY,
  FLOW_TICKET_SECRET,
  PROCESS_LOG_TAIL_BYTES,
} from './constants'

function appendTail(current: string, chunk: Buffer): string {
  const combined = current + chunk.toString('utf8')
  if (combined.length <= PROCESS_LOG_TAIL_BYTES) {
    return combined
  }
  return combined.slice(combined.length - PROCESS_LOG_TAIL_BYTES)
}

export async function runCheckedCommand(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv },
): Promise<void> {
  await new Promise<void>((resolveDone, rejectDone) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      output = appendTail(output, chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      output = appendTail(output, chunk)
    })
    child.once('error', (err) => {
      rejectDone(
        new Error(
          `failed to spawn ${command} ${args.join(' ')}: ${err.message}`,
        ),
      )
    })
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolveDone()
        return
      }
      const detail = output.trim()
      const status = signal ? `signal ${signal}` : `exit code ${code}`
      rejectDone(
        new Error(
          `${command} ${args.join(' ')} failed (${status})${detail ? `:\n${detail}` : ''}`,
        ),
      )
    })
  })
}

export function attachLogTail(child: ChildProcess): () => string {
  let tail = ''
  const onData = (chunk: Buffer) => {
    tail = appendTail(tail, chunk)
  }
  child.stdout?.on('data', onData)
  child.stderr?.on('data', onData)
  return () => tail.trim()
}

export async function waitForProcessReady(
  name: string,
  child: ChildProcess,
  getLogTail: () => string,
  check: () => Promise<void>,
): Promise<void> {
  let settled = false
  let onExit:
    ((code: number | null, signal: NodeJS.Signals | null) => void) | undefined
  let onError: ((err: Error) => void) | undefined

  const earlyExit = new Promise<never>((_resolve, reject) => {
    onExit = (code, signal) => {
      if (settled) return
      const status = signal ? `signal ${signal}` : `exit code ${code}`
      const logs = getLogTail()
      reject(
        new Error(
          `${name} exited before passing health check (${status})${logs ? `:\n${logs}` : ''}`,
        ),
      )
    }
    onError = (err) => {
      if (settled) return
      reject(new Error(`${name} failed to start: ${err.message}`))
    }
    child.once('exit', onExit)
    child.once('error', onError)
  })

  try {
    await Promise.race([check(), earlyExit])
  } catch (err) {
    const logs = getLogTail()
    if (err instanceof Error && logs && !err.message.includes(logs)) {
      throw new Error(`${err.message}\n${name} output:\n${logs}`)
    }
    throw err
  } finally {
    settled = true
    if (onExit) child.off('exit', onExit)
    if (onError) child.off('error', onError)
  }
}

export function buildGatewayEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of AMBIENT_GATEWAY_ENV_TO_CLEAR) {
    delete env[key]
  }
  // Pass storage secrets through the environment only, never as CLI flags.
  env.LUMAVAULT_TICKET_SECRET = FLOW_TICKET_SECRET
  env.LUMAVAULT_SERVICE_KEY = FLOW_SERVICE_KEY
  return env
}

export function buildApiEnv(params: {
  readonly apiPort: number
  readonly databaseUrl: string
  readonly gatewayUrl: string
  readonly apiUrl: string
  readonly portalUrl: string
  readonly smtpUrl: string
  readonly overrides?: Readonly<Record<string, string | undefined>>
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of AMBIENT_API_ENV_TO_CLEAR) {
    delete env[key]
  }
  // Keep NODE_ENV off production so Better Auth sign-in rate limiting stays disabled.
  env.NODE_ENV = 'development'
  env.PORT = String(params.apiPort)
  env.DATABASE_URL = params.databaseUrl
  env.LUMAVAULT_GATEWAY_URL = params.gatewayUrl
  env.LUMAVAULT_API_URL = params.apiUrl
  env.LUMAVAULT_PORTAL_URL = params.portalUrl
  env.LUMAVAULT_WEB_ORIGINS = params.portalUrl
  env.SMTP_URL = params.smtpUrl
  env.BETTER_AUTH_SECRET = FLOW_BETTER_AUTH_SECRET
  env.LUMAVAULT_TICKET_SECRET = FLOW_TICKET_SECRET
  env.LUMAVAULT_SERVICE_KEY = FLOW_SERVICE_KEY
  env.LUMAVAULT_RELAY_SECRET = FLOW_RELAY_SECRET
  env.LUMAVAULT_RELAY_URL = FLOW_RELAY_URL

  if (params.overrides) {
    for (const [key, value] of Object.entries(params.overrides)) {
      if (value === undefined) {
        delete env[key]
      } else {
        env[key] = value
      }
    }
  }
  return env
}
