import { log } from '#/lib/logger.js'
import nodemailer from 'nodemailer'

import { SMTP_TIMEOUT_MS } from './constants.js'
import type { RenderedEmail } from './render.js'

export interface OutgoingEmail extends RenderedEmail {
  to: string
  /** The one link the email exists to deliver, printed in development when no SMTP server is set. */
  link: string
}

export interface Mailer {
  send(email: OutgoingEmail): Promise<void>
  close(): Promise<void>
}

export interface MailerOptions {
  /** For example smtp://localhost:1025 for Mailpit. Unset prints emails to the log, in development only. */
  smtpUrl?: string
  from: string
  /** Only development may print sign-in links, since anyone who reads the log could use them. */
  development: boolean
  log?: (line: string) => void
  /** Overrides SMTP_TIMEOUT_MS, so tests need not wait the full timeout. */
  timeoutMs?: number
}

export function createMailer(options: MailerOptions): Mailer {
  const logLine = options.log ?? ((line) => log().info(line))
  if (!options.smtpUrl) {
    if (!options.development) {
      throw new Error('SMTP_URL is required outside development')
    }
    return {
      async send(email) {
        logLine(`email to ${email.to}: ${email.subject}\n  link: ${email.link}`)
      },
      async close() {},
    }
  }
  const timeout = options.timeoutMs ?? SMTP_TIMEOUT_MS
  const transport = nodemailer.createTransport({
    url: options.smtpUrl,
    connectionTimeout: timeout,
    greetingTimeout: timeout,
    socketTimeout: timeout,
  })
  return {
    async send(email) {
      try {
        await transport.sendMail({
          from: options.from,
          to: email.to,
          subject: email.subject,
          html: email.html,
          text: email.text,
        })
      } catch (err) {
        // The code alone, since SMTP error messages can quote the recipient.
        const code = (err as { code?: unknown }).code
        logLine(
          `email send failed: ${typeof code === 'string' ? code : 'unknown error'}`,
        )
        throw err
      }
    },
    async close() {
      transport.close()
    },
  }
}
