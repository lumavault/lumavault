import { setTimeout as sleep } from 'node:timers/promises'

import { MAIL_POLL_INTERVAL_MS, MAIL_WAIT_TIMEOUT_MS } from './constants'
import type { SeedMail } from './context'

interface MailpitSummary {
  readonly ID: string
}

/** Reads emails from Mailpit, where make dev sends every email. */
export function createMailpitMail(mailpitUrl: string): SeedMail {
  const base = mailpitUrl.replace(/\/+$/, '')

  async function getJson<T>(path: string): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${base}${path}`)
    } catch (err) {
      throw new Error(
        `cannot reach Mailpit at ${base}; start it with docker compose up -d`,
        { cause: err },
      )
    }
    if (!res.ok) {
      throw new Error(`Mailpit ${path} answered ${res.status}`)
    }
    return (await res.json()) as T
  }

  async function messageIds(recipient: string): Promise<string[]> {
    const query = encodeURIComponent(`to:"${recipient}"`)
    const { messages } = await getJson<{ messages: MailpitSummary[] }>(
      `/api/v1/search?query=${query}`,
    )
    return messages.map((m) => m.ID)
  }

  return {
    async expectLink(recipient, pattern, send) {
      const seen = new Set(await messageIds(recipient))
      await send()
      const deadline = Date.now() + MAIL_WAIT_TIMEOUT_MS
      while (Date.now() < deadline) {
        // Another email, such as an invite sent just before, can arrive first, so check each.
        for (const id of await messageIds(recipient)) {
          if (seen.has(id)) continue
          seen.add(id)
          const { Text } = await getJson<{ Text: string }>(
            `/api/v1/message/${id}`,
          )
          const link = pattern.exec(Text)?.[0]
          if (link) return link
        }
        await sleep(MAIL_POLL_INTERVAL_MS)
      }
      throw new Error(
        `no email with a link like ${pattern} reached ${recipient} in Mailpit; is the API's SMTP_URL pointed at Mailpit?`,
      )
    },
  }
}
