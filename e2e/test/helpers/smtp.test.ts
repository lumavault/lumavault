import { createConnection, type Socket } from 'node:net'
import { createServer } from 'node:http'
import {
  extractLinks,
  extractMagicLink,
  parseEmailBodies,
  waitForMagicLink,
} from '#/helpers/smtp'
import { startSmtpServer, type CapturedEmail } from '#/smtp'
import { afterEach, describe, expect, it } from 'vitest'

function makeCapturedEmail(
  raw: string,
  overrides: Partial<Omit<CapturedEmail, 'raw'>> = {},
): CapturedEmail {
  return {
    from: overrides.from ?? 'noreply@lumavault.local',
    to: overrides.to ?? ['owner@example.com'],
    subject: overrides.subject ?? 'Your LumaVault sign-in link',
    raw,
    receivedAt: overrides.receivedAt ?? new Date('2026-11-30T00:00:00Z'),
  }
}

async function getFreePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  if (!address || typeof address === 'string') {
    throw new Error('failed to allocate free port')
  }
  return address.port
}

async function sendRawSmtpMessage(params: {
  readonly port: number
  readonly from: string
  readonly to: string
  readonly raw: string
}): Promise<void> {
  const socket: Socket = createConnection({
    host: '127.0.0.1',
    port: params.port,
  })
  socket.setEncoding('utf8')

  let buffer = ''
  const waitLine = (): Promise<string> =>
    new Promise((resolve, reject) => {
      const check = () => {
        const idx = buffer.indexOf('\n')
        if (idx >= 0) {
          const line = buffer.slice(0, idx + 1)
          buffer = buffer.slice(idx + 1)
          cleanup()
          resolve(line)
        }
      }
      const onData = (chunk: string) => {
        buffer += chunk
        check()
      }
      const onError = (err: Error) => {
        cleanup()
        reject(err)
      }
      const cleanup = () => {
        socket.off('data', onData)
        socket.off('error', onError)
      }
      socket.on('data', onData)
      socket.on('error', onError)
      check()
    })

  const readReply = async (): Promise<string> => {
    let reply = ''
    while (true) {
      const line = await waitLine()
      reply += line
      if (/^\d{3} /.test(line)) {
        return reply
      }
    }
  }

  try {
    await readReply()
    socket.write('EHLO localhost\r\n')
    await readReply()
    socket.write(`MAIL FROM:<${params.from}>\r\n`)
    await readReply()
    socket.write(`RCPT TO:<${params.to}>\r\n`)
    await readReply()
    socket.write('DATA\r\n')
    await readReply()
    const normalized = params.raw.replace(/\r?\n/g, '\r\n')
    socket.write(`${normalized}\r\n.\r\n`)
    await readReply()
    socket.write('QUIT\r\n')
    await readReply()
  } finally {
    socket.end()
  }
}

describe('smtp email parsing and magic-link helpers', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn()
    }
  })

  it('decodes multipart/alternative quoted-printable soft breaks and multi-byte UTF-8', () => {
    const raw = [
      'From: noreply@lumavault.local',
      'To: owner@example.com',
      'Subject: Your LumaVault sign-in link',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative;',
      ' boundary="----=_Part_1_12345.67890"',
      '',
      '------=_Part_1_12345.67890',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Caf=C3=A9 login link [http://localhost:4100/api/auth/magic-link/verify?tok=',
      'en=3Dabc123def456&callbackURL=3Dhttp%3A%2F%2Flocalhost%3A3100%2F]',
      '',
      'Note=3Dtrue Caf=C3=',
      '=A9',
      '------=_Part_1_12345.67890',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '<a href=3D"http://localhost:4100/api/auth/magic-link/verify?token=3Dabc123=',
      'def456&amp;callbackURL=3Dhttp%3A%2F%2Flocalhost%3A3100%2F">Sign in</a>',
      '------=_Part_1_12345.67890--',
      '',
    ].join('\r\n')

    const bodies = parseEmailBodies(raw)
    expect(bodies.text).toContain('Café login link')
    expect(bodies.text).toContain('Note=true Café')
    expect(bodies.text).toContain(
      'http://localhost:4100/api/auth/magic-link/verify?token=abc123def456&callbackURL=http%3A%2F%2Flocalhost%3A3100%2F',
    )
    expect(bodies.html).toContain(
      'href="http://localhost:4100/api/auth/magic-link/verify?token=abc123def456&amp;callbackURL=http%3A%2F%2Flocalhost%3A3100%2F"',
    )

    const message = makeCapturedEmail(raw)
    expect(extractLinks(message)).toEqual([
      'http://localhost:4100/api/auth/magic-link/verify?token=abc123def456&callbackURL=http%3A%2F%2Flocalhost%3A3100%2F',
    ])
    expect(
      extractMagicLink(message, { apiUrl: 'http://localhost:4100' }),
    ).toBe(
      'http://localhost:4100/api/auth/magic-link/verify?token=abc123def456&callbackURL=http%3A%2F%2Flocalhost%3A3100%2F',
    )
  })

  it('decodes nested multipart base64 parts and HTML entity fallback', () => {
    const htmlPayload = [
      '<html><body>',
      '<p>Click <a href="http://localhost:4200/api/auth/magic-link/verify?token=base64tok&#38;callbackURL=http%3A%2F%2Flocalhost%3A3200%2F">here</a>.</p>',
      '</body></html>',
    ].join('')
    const textPayload = 'Sign in from your browser to continue.'

    const raw = [
      'Content-Type: multipart/mixed; boundary="outer-boundary"',
      '',
      '--outer-boundary',
      'Content-Type: multipart/alternative; boundary=inner-boundary',
      '',
      '--inner-boundary',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(textPayload, 'utf8').toString('base64'),
      '--inner-boundary',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(htmlPayload, 'utf8')
        .toString('base64')
        .replace(/(.{40})/g, '$1\r\n'),
      '--inner-boundary--',
      '--outer-boundary--',
    ].join('\r\n')

    const bodies = parseEmailBodies(raw)
    expect(bodies.text).toBe(textPayload)
    expect(bodies.html).toBe(htmlPayload)

    const message = makeCapturedEmail(raw)
    expect(extractLinks(message)).toEqual([
      'http://localhost:4200/api/auth/magic-link/verify?token=base64tok&callbackURL=http%3A%2F%2Flocalhost%3A3200%2F',
    ])
    expect(
      extractMagicLink(message, { apiUrl: 'http://localhost:4200' }),
    ).toBe(
      'http://localhost:4200/api/auth/magic-link/verify?token=base64tok&callbackURL=http%3A%2F%2Flocalhost%3A3200%2F',
    )
  })

  it('trims trailing punctuation from plain-text URLs and validates origin and token', () => {
    const raw = [
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Other link (https://example.com/docs).',
      'Wrong origin <http://localhost:9999/api/auth/magic-link/verify?token=bad>.',
      'Missing token [http://localhost:4300/api/auth/magic-link/verify?callbackURL=%2F].',
      'Valid link [http://localhost:4300/api/auth/magic-link/verify?token=good123&callbackURL=%2F].',
    ].join('\r\n')

    const message = makeCapturedEmail(raw)
    expect(extractLinks(message)).toEqual([
      'https://example.com/docs',
      'http://localhost:9999/api/auth/magic-link/verify?token=bad',
      'http://localhost:4300/api/auth/magic-link/verify?callbackURL=%2F',
      'http://localhost:4300/api/auth/magic-link/verify?token=good123&callbackURL=%2F',
    ])
    expect(
      extractMagicLink(message, { apiUrl: 'http://localhost:4300' }),
    ).toBe(
      'http://localhost:4300/api/auth/magic-link/verify?token=good123&callbackURL=%2F',
    )

    expect(() =>
      extractMagicLink(message, { apiUrl: 'http://localhost:4444' }),
    ).toThrow('no magic-link verification URL found')
  })

  it('treats headerless raw bodies as plain text without losing content', () => {
    const raw =
      'Hello there!\n\nOpen http://localhost:4500/api/auth/magic-link/verify?token=plain123 now.'
    const bodies = parseEmailBodies(raw)
    expect(bodies.text).toBe(raw)
    expect(extractMagicLink(makeCapturedEmail(raw))).toBe(
      'http://localhost:4500/api/auth/magic-link/verify?token=plain123',
    )
  })

  it('preserves headerless raw bodies starting with a bare URL before a blank line', () => {
    const rawHttp =
      'http://localhost:4100/api/auth/magic-link/verify?token=bare123\n\nClick above to sign in.'
    expect(parseEmailBodies(rawHttp).text).toBe(rawHttp)
    expect(
      extractMagicLink(makeCapturedEmail(rawHttp), {
        apiUrl: 'http://localhost:4100',
      }),
    ).toBe('http://localhost:4100/api/auth/magic-link/verify?token=bare123')

    const rawHttps =
      'https://example.com/intro\r\n\r\nSign in: http://localhost:4100/api/auth/magic-link/verify?token=bare456'
    expect(parseEmailBodies(rawHttps).text).toBe(rawHttps)
    expect(
      extractMagicLink(makeCapturedEmail(rawHttps), {
        apiUrl: 'http://localhost:4100',
      }),
    ).toBe('http://localhost:4100/api/auth/magic-link/verify?token=bare456')
  })

  it('decodes uppercase hex HTML entities such as &#X26; in magic-link hrefs', () => {
    const raw = [
      'Content-Type: text/html; charset=utf-8',
      '',
      '<a href="http://localhost:4100/api/auth/magic-link/verify?token=html_tok&#X26;callbackURL=%2F">Sign in</a>',
    ].join('\r\n')

    const message = makeCapturedEmail(raw)
    expect(extractLinks(message)).toEqual([
      'http://localhost:4100/api/auth/magic-link/verify?token=html_tok&callbackURL=%2F',
    ])
    expect(
      extractMagicLink(message, { apiUrl: 'http://localhost:4100' }),
    ).toBe(
      'http://localhost:4100/api/auth/magic-link/verify?token=html_tok&callbackURL=%2F',
    )
  })

  it('finds magic link in text/html when text/plain only contains non-magic URLs', () => {
    const raw = [
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="mix-boundary"',
      '',
      '--mix-boundary',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Need help? Visit https://lumavault.example.com/help for support.',
      '--mix-boundary',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p><a href="http://localhost:4100/api/auth/magic-link/verify?token=htmlonly123&amp;callbackURL=%2F">Sign in</a></p><p><a href="https://lumavault.example.com/help">Help</a></p>',
      '--mix-boundary--',
    ].join('\r\n')

    const message = makeCapturedEmail(raw)
    expect(extractLinks(message)).toEqual([
      'https://lumavault.example.com/help',
      'http://localhost:4100/api/auth/magic-link/verify?token=htmlonly123&callbackURL=%2F',
    ])
    expect(
      extractMagicLink(message, { apiUrl: 'http://localhost:4100' }),
    ).toBe(
      'http://localhost:4100/api/auth/magic-link/verify?token=htmlonly123&callbackURL=%2F',
    )
  })

  it('waits for magic-link email over real SMTP and filters by since, recipient, and subject', async () => {
    const port = await getFreePort()
    const smtp = await startSmtpServer(port)
    cleanups.push(() => smtp.service.stop())

    const staleRaw = [
      'From: noreply@lumavault.local',
      'To: owner@example.com',
      'Subject: Your LumaVault sign-in link',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'http://localhost:4600/api/auth/magic-link/verify?token=stale-token',
    ].join('\r\n')

    await sendRawSmtpMessage({
      port,
      from: 'noreply@lumavault.local',
      to: 'owner@example.com',
      raw: staleRaw,
    })

    const since = new Date(Date.now() + 5)
    await new Promise((resolve) => setTimeout(resolve, 15))

    const wrongRecipientRaw = [
      'From: noreply@lumavault.local',
      'To: other@example.com',
      'Subject: Your LumaVault sign-in link',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'http://localhost:4600/api/auth/magic-link/verify?token=other-user-token',
    ].join('\r\n')

    await sendRawSmtpMessage({
      port,
      from: 'noreply@lumavault.local',
      to: 'other@example.com',
      raw: wrongRecipientRaw,
    })

    const freshRaw = [
      'From: noreply@lumavault.local',
      'To: OWNER@EXAMPLE.COM',
      'Subject: Your LumaVault sign-in link',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Sign in [http://localhost:4600/api/auth/magic-link/verify?token=3Dfresh-=',
      'token-789&callbackURL=3Dhttp%3A%2F%2Flocalhost%3A3600%2F]',
      '--b1',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '<a href=3D"http://localhost:4600/api/auth/magic-link/verify?token=3Dfresh-=',
      'token-789&amp;callbackURL=3Dhttp%3A%2F%2Flocalhost%3A3600%2F">Sign in</a>',
      '--b1--',
    ].join('\r\n')

    const waitPromise = waitForMagicLink(smtp.mail, {
      to: 'Owner@Example.com',
      apiUrl: 'http://localhost:4600',
      since,
      timeoutMs: 5_000,
    })

    await sendRawSmtpMessage({
      port,
      from: 'noreply@lumavault.local',
      to: 'OWNER@EXAMPLE.COM',
      raw: freshRaw,
    })

    const delivery = await waitPromise
    expect(delivery.url).toBe(
      'http://localhost:4600/api/auth/magic-link/verify?token=fresh-token-789&callbackURL=http%3A%2F%2Flocalhost%3A3600%2F',
    )
    expect(delivery.message.receivedAt.getTime()).toBeGreaterThanOrEqual(
      since.getTime(),
    )

    await expect(
      waitForMagicLink(smtp.mail, {
        to: 'missing@example.com',
        timeoutMs: 50,
      }),
    ).rejects.toThrow('timed out waiting for email')
  })
})
