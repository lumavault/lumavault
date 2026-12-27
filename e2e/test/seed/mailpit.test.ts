import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { MAGIC_LINK_PATTERN } from '#/seed/constants'
import { createMailpitMail } from '#/seed/mailpit'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const RECIPIENT = 'seed-owner@example.test'
const OLD_LINK = 'http://localhost:4000/api/auth/magic-link/verify?token=old'
const NEW_LINK = 'http://localhost:4000/api/auth/magic-link/verify?token=new'

// A stand-in for the two Mailpit API routes the reader calls, newest message first.
let messages: { id: string; text: string }[]
let server: Server
let mailpitUrl: string

beforeEach(async () => {
  messages = [{ id: 'old', text: `Sign in ${OLD_LINK}` }]
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://mailpit')
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/api/v1/search') {
      res.end(JSON.stringify({ messages: messages.map((m) => ({ ID: m.id })) }))
      return
    }
    const id = url.pathname.replace('/api/v1/message/', '')
    const message = messages.find((m) => m.id === id)
    if (!message) {
      res.statusCode = 404
      res.end('{}')
      return
    }
    res.end(JSON.stringify({ Text: message.text }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  mailpitUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
})

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
})

describe('createMailpitMail', () => {
  it('skips emails from before the send and returns the link from a newer one', async () => {
    const mail = createMailpitMail(mailpitUrl)
    const link = await mail.expectLink(
      RECIPIENT,
      MAGIC_LINK_PATTERN,
      async () => {
        // An invite email arrives first, then the sign-in email.
        messages.unshift({
          id: 'invite',
          text: 'Join at http://localhost:3000/invite/x',
        })
        setTimeout(
          () => messages.unshift({ id: 'new', text: `Sign in ${NEW_LINK}` }),
          300,
        )
      },
    )
    expect(link).toBe(NEW_LINK)
  })

  it('says how to start Mailpit when it cannot be reached', async () => {
    await new Promise((resolve) => server.close(resolve))
    server = createServer()
    const mail = createMailpitMail(mailpitUrl)
    await expect(
      mail.expectLink(RECIPIENT, MAGIC_LINK_PATTERN, async () => {}),
    ).rejects.toThrow('docker compose up -d')
  })
})
