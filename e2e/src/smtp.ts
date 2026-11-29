import type { ManagedService } from '@lumavault/lumaflow'
import { SMTPServer } from 'smtp-server'

import { DEFAULT_MAIL_WAIT_TIMEOUT_MS } from './constants'

export interface CapturedEmail {
  readonly from: string | undefined
  readonly to: readonly string[]
  readonly subject: string | undefined
  readonly raw: string
  readonly receivedAt: Date
}

export interface MailFilter {
  readonly to?: string
  readonly subject?: string | RegExp
}

export interface MailInbox {
  messages(): readonly CapturedEmail[]
  waitForMessage(
    filter?: MailFilter | ((message: CapturedEmail) => boolean),
    options?: { readonly timeoutMs?: number },
  ): Promise<CapturedEmail>
  clear(): void
}

export interface StartedSmtpServer {
  readonly service: ManagedService
  readonly mail: MailInbox
}

interface PendingWaiter {
  readonly predicate: (message: CapturedEmail) => boolean
  readonly resolve: (message: CapturedEmail) => void
  readonly reject: (err: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

function extractSubject(raw: string): string | undefined {
  const headerSplit = raw.indexOf('\r\n\r\n')
  const altSplit = headerSplit >= 0 ? headerSplit : raw.indexOf('\n\n')
  const headerBlock = altSplit >= 0 ? raw.slice(0, altSplit) : raw
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ')
  const match = /^subject:\s*(.+)$/im.exec(unfolded)
  return match?.[1]?.trim()
}

function toPredicate(
  filter?: MailFilter | ((message: CapturedEmail) => boolean),
): (message: CapturedEmail) => boolean {
  if (!filter) {
    return () => true
  }
  if (typeof filter === 'function') {
    return filter
  }
  const targetTo = filter.to?.toLowerCase()
  const targetSubject = filter.subject
  return (message) => {
    if (
      targetTo &&
      !message.to.some((addr) => addr.toLowerCase() === targetTo)
    ) {
      return false
    }
    if (targetSubject !== undefined) {
      const subject = message.subject ?? ''
      if (targetSubject instanceof RegExp) {
        if (!targetSubject.test(subject)) return false
      } else if (!subject.includes(targetSubject)) {
        return false
      }
    }
    return true
  }
}

export async function startSmtpServer(
  port: number,
): Promise<StartedSmtpServer> {
  const captured: CapturedEmail[] = []
  const waiters = new Set<PendingWaiter>()
  let stopped = false

  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onData(stream, session, callback) {
      const chunks: Buffer[] = []
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      stream.on('error', (err) => callback(err))
      stream.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const message: CapturedEmail = {
          from: session.envelope.mailFrom
            ? session.envelope.mailFrom.address
            : undefined,
          to: session.envelope.rcptTo.map((recipient) => recipient.address),
          subject: extractSubject(raw),
          raw,
          receivedAt: new Date(),
        }
        captured.push(message)
        for (const waiter of [...waiters]) {
          if (waiter.predicate(message)) {
            waiters.delete(waiter)
            clearTimeout(waiter.timer)
            waiter.resolve(message)
          }
        }
        callback()
      })
    },
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.server.off('error', onError)
      resolve()
    }
    server.server.once('error', onError)
    server.server.once('listening', onListening)
    server.listen(port, '127.0.0.1')
  })

  let stopPromise: Promise<void> | undefined
  const service: ManagedService = {
    name: 'smtp',
    stop(): Promise<void> {
      if (stopPromise) return stopPromise
      stopped = true
      for (const waiter of waiters) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('smtp server stopped before message arrived'))
      }
      waiters.clear()
      stopPromise = new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
      return stopPromise
    },
  }

  const mail: MailInbox = {
    messages(): readonly CapturedEmail[] {
      return [...captured]
    },
    waitForMessage(filter, options): Promise<CapturedEmail> {
      const predicate = toPredicate(filter)
      const existing = captured.find(predicate)
      if (existing) {
        return Promise.resolve(existing)
      }
      if (stopped) {
        return Promise.reject(new Error('smtp server has already stopped'))
      }
      const timeoutMs = options?.timeoutMs ?? DEFAULT_MAIL_WAIT_TIMEOUT_MS
      return new Promise<CapturedEmail>((resolve, reject) => {
        const waiter: PendingWaiter = {
          predicate,
          resolve,
          reject,
          timer: setTimeout(() => {
            waiters.delete(waiter)
            reject(
              new Error(`timed out waiting for email after ${timeoutMs}ms`),
            )
          }, timeoutMs),
        }
        waiter.timer.unref()
        waiters.add(waiter)
      })
    },
    clear(): void {
      captured.length = 0
    },
  }

  return { service, mail }
}
