// HTTP(S) source: fetches 1 MiB pieces with Range requests into a sparse temp
// file, preferring pieces just ahead of any active reader. Mirrors the Go
// relay's httpsrc.go so the two can be compared.
import { mkdir, open, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'

const PIECE = 1 << 20
const WORKERS = 4
const AHEAD = 16

export async function openHttp (url, dir, rateLimit) {
  const head = await fetch(url, { headers: { Range: 'bytes=0-0' } })
  await head.body?.cancel()
  if (head.status !== 206) throw new Error(`source does not support ranges: ${head.status}`)
  const size = Number(head.headers.get('content-range').split('/')[1])
  await mkdir(dir, { recursive: true })
  const name = basename(new URL(head.url).pathname)
  const file = join(dir, name)
  const fh = await open(file, 'w+')
  await fh.truncate(size)
  const src = new HttpSource({ url, name, file, dir, size, fh, rateLimit })
  for (let i = 0; i < WORKERS; i++) src.worker()
  return src
}

class HttpSource {
  constructor ({ url, name, file, dir, size, fh, rateLimit }) {
    Object.assign(this, { url, name, file, dir, size, fh })
    const n = Math.ceil(size / PIECE)
    this.done = new Array(n).fill(false)
    this.inFlight = new Map() // piece index to AbortController
    this.readers = new Map()
    this.waiters = []
    this.blocked = new Map() // piece index to number of readers blocked on it
    this.got = 0
    this.start = Date.now()
    this.closed = false
    this.bucket = rateLimit > 0 ? new Bucket(rateLimit) : null
  }

  // A piece a reader is blocked on comes first, and while any reader is
  // blocked nothing else starts, so the player gets all the bandwidth. Then
  // pieces just ahead of each reader, then the rest in order.
  next () {
    for (const i of this.blocked.keys()) if (!this.inFlight.has(i)) return i
    if (this.blocked.size > 0) return -2
    for (const pos of this.readers.values()) {
      const p = Math.floor(pos / PIECE)
      for (let i = p; i < Math.min(p + AHEAD, this.done.length); i++) {
        if (!this.done[i] && !this.inFlight.has(i)) return i
      }
    }
    const i = this.done.findIndex((d, j) => !d && !this.inFlight.has(j))
    if (i >= 0) return i
    return this.done.some(d => !d) ? -2 : -1
  }

  block (i) {
    this.blocked.set(i, (this.blocked.get(i) ?? 0) + 1)
    for (const [j, ac] of this.inFlight) if (!this.blocked.has(j)) ac.abort()
    this.wake()
  }

  unblock (i) {
    const n = this.blocked.get(i) - 1
    n > 0 ? this.blocked.set(i, n) : this.blocked.delete(i)
    this.wake()
  }

  wake () {
    const w = this.waiters
    this.waiters = []
    w.forEach(fn => fn())
  }

  async worker () {
    while (!this.closed) {
      const i = this.next()
      if (i === -2) {
        await new Promise(resolve => this.waiters.push(resolve))
        continue
      }
      if (i < 0) return
      const ac = new AbortController()
      this.inFlight.set(i, ac)
      try {
        await this.fetchPiece(i, ac.signal)
        this.done[i] = true
        this.got += Math.min(PIECE, this.size - i * PIECE)
      } catch (err) {
        if (this.closed) return
        if (ac.signal.aborted) continue // preempted for a blocked reader
        console.log(`piece ${i}: ${err.message} (retrying)`)
        await new Promise(resolve => setTimeout(resolve, 1000))
      } finally {
        this.inFlight.delete(i)
        this.wake()
      }
    }
  }

  async fetchPiece (i, signal) {
    const off = i * PIECE
    const end = Math.min(off + PIECE, this.size) - 1
    const res = await fetch(this.url, {
      headers: { Range: `bytes=${off}-${end}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)])
    })
    if (res.status !== 206) throw new Error(`status ${res.status}`)
    const buf = Buffer.alloc(end - off + 1)
    let n = 0
    for await (const chunk of res.body) {
      if (this.bucket) await this.bucket.take(chunk.length)
      Buffer.from(chunk).copy(buf, n)
      n += chunk.length
    }
    if (n !== buf.length) throw new Error(`short piece ${n}/${buf.length}`)
    await this.fh.write(buf, 0, buf.length, off)
  }

  waitFor (i, signal) {
    if (this.done[i]) return Promise.resolve()
    this.block(i)
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = err => {
        if (settled) return
        settled = true
        this.unblock(i)
        err ? reject(err) : resolve()
      }
      const check = () => {
        if (settled) return
        if (signal?.aborted) return finish(new Error('aborted'))
        if (this.done[i]) return finish()
        this.waiters.push(check)
      }
      signal?.addEventListener('abort', check, { once: true })
      this.waiters.push(check)
    })
  }

  // createReadStream yields bytes start..end inclusive, waiting piece by piece.
  createReadStream (start, end, signal) {
    const self = this
    const key = Symbol('reader')
    async function * gen () {
      let pos = start
      self.readers.set(key, pos)
      try {
        while (pos <= end) {
          const i = Math.floor(pos / PIECE)
          self.readers.set(key, pos)
          await self.waitFor(i, signal)
          const pieceEnd = Math.min((i + 1) * PIECE, self.size, end + 1)
          const buf = Buffer.alloc(pieceEnd - pos)
          await self.fh.read(buf, 0, buf.length, pos)
          pos = pieceEnd
          yield buf
        }
      } finally {
        self.readers.delete(key)
      }
    }
    return Readable.from(gen())
  }

  status () {
    const el = (Date.now() - this.start) / 1000
    return {
      kind: 'http',
      name: this.name,
      size: this.size,
      downloaded: this.got,
      rateBps: Math.round(this.got / el),
      peers: 0,
      have: coalesce(this.done, PIECE, this.size),
      dir: this.dir
    }
  }

  async close () {
    this.closed = true
    this.wake()
    await this.fh.close()
    await rm(this.dir, { recursive: true, force: true })
  }
}

class Bucket {
  constructor (rate) {
    this.rate = rate
    this.tokens = rate / 10
    setInterval(() => { this.tokens = this.rate / 10 }, 100).unref()
  }

  async take (n) {
    while (this.tokens < Math.min(n, this.rate / 10)) await new Promise(resolve => setTimeout(resolve, 10))
    this.tokens -= n
  }
}

export function coalesce (done, pieceLen, size) {
  const out = []
  for (let i = 0; i < done.length; i++) {
    if (!done[i]) continue
    let j = i
    while (j + 1 < done.length && done[j + 1]) j++
    out.push([i * pieceLen, Math.min((j + 1) * pieceLen, size)])
    i = j
  }
  return out
}
