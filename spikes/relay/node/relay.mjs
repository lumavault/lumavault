// Throwaway spike for LUM-155. Downloads a torrent (webtorrent) or an HTTP(S)
// file to a temp folder and serves the video at a local URL with byte ranges
// while the download is still running.
import { createReadStream as fsStream } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import parseTorrent from 'parse-torrent'
import WebTorrent from 'webtorrent'
import { coalesce, openHttp } from './http-source.mjs'

const { values: args } = parseArgs({
  options: {
    addr: { type: 'string', default: '127.0.0.1:8791' },
    dir: { type: 'string' },
    rate: { type: 'string', default: '0' },
    web: { type: 'string', default: '../web' },
    'no-webseed': { type: 'boolean', default: false }
  }
})
const [host, port] = args.addr.split(':')
const rate = Number(args.rate)
const dir = args.dir ?? await mkdtemp(join(tmpdir(), 'relay-node-'))
const webDir = resolve(args.web)

let client = null
const sources = new Map()
const bySrc = new Map()
let nextId = 0

const VIDEO = ['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi']
const TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm' }

const isTorrent = src => src.startsWith('magnet:') || src.split('?')[0].endsWith('.torrent')

async function openTorrent (src) {
  client ??= new WebTorrent({ downloadLimit: rate > 0 ? rate : -1, uploadLimit: -1 })
  const raw = /^https?:/.test(src) ? Buffer.from(await (await fetch(src)).arrayBuffer()) : src.startsWith('magnet:') ? src : await readFile(src)
  const input = await parseTorrent(raw)
  // Web seeds are plain HTTP mirrors listed in the torrent. Dropping them
  // forces real peers, which is what most add-on results will have.
  if (args['no-webseed']) input.urlList = []
  const torrent = await new Promise((resolve, reject) => {
    const t = client.add(input, { path: join(dir, 'torrent') })
    const timer = setTimeout(() => reject(new Error('no metadata from peers')), 120_000)
    t.once('ready', () => { clearTimeout(timer); resolve(t) })
    t.once('error', reject)
  })
  const file = torrent.files
    .filter(f => VIDEO.includes(extname(f.name).toLowerCase()))
    .sort((a, b) => b.length - a.length)[0]
  if (!file) throw new Error('no video file in torrent')
  // Download only the chosen file; streams raise priority around their position.
  torrent.files.forEach(f => f !== file && f.deselect())
  file.select()
  let last = { t: Date.now(), done: 0, rate: 0 }
  return {
    name: file.name,
    size: file.length,
    createReadStream: (start, end) => file.createReadStream({ start, end }),
    status () {
      const now = Date.now()
      if (now - last.t > 1000) last = { t: now, done: file.downloaded, rate: Math.round((file.downloaded - last.done) / ((now - last.t) / 1000)) }
      const have = []
      for (let i = file._startPiece; i <= file._endPiece; i++) have.push(torrent.bitfield.get(i))
      return {
        kind: 'torrent',
        name: file.name,
        size: file.length,
        downloaded: file.downloaded,
        rateBps: last.rate,
        peers: torrent.numPeers,
        have: coalesce(have, torrent.pieceLength, file.length),
        dir: torrent.path
      }
    }
  }
}

async function handleOpen (req, res, url) {
  const src = (url.searchParams.get('src') ?? '').trim()
  if (!src) return send(res, 400, 'missing src')
  let id = bySrc.get(src)
  if (!id) {
    const t0 = Date.now()
    id = String(++nextId)
    const s = isTorrent(src) ? await openTorrent(src) : await openHttp(src, join(dir, 'http', id), rate)
    sources.set(id, s)
    bySrc.set(src, id)
    console.log(`opened ${src} as ${id} (${s.name}, ${s.size} bytes) in ${Date.now() - t0} ms`)
  }
  const s = sources.get(id)
  json(res, { id, name: s.name, size: s.size, streamUrl: `/stream/${id}`, statusUrl: `/status/${id}`, rewrapUrl: null })
}

function handleStream (req, res, id) {
  const s = sources.get(id)
  if (!s) return send(res, 404, 'not found')
  const range = req.headers.range
  let start = 0
  let end = s.size - 1
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range)
  if (m) {
    if (m[1] === '') {
      start = Math.max(0, s.size - Number(m[2]))
    } else {
      start = Number(m[1])
      if (m[2] !== '') end = Math.min(Number(m[2]), s.size - 1)
    }
    if (start > end || start >= s.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${s.size}` })
      return res.end()
    }
  }
  const headers = {
    'Content-Type': TYPES[extname(s.name).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1
  }
  if (m) headers['Content-Range'] = `bytes ${start}-${end}/${s.size}`
  res.writeHead(m ? 206 : 200, headers)
  if (req.method === 'HEAD') return res.end()
  const t0 = Date.now()
  console.log(`stream ${id} range=${range ?? ''}`)
  const ac = new AbortController()
  // webtorrent ignores end=0, so cap the bytes ourselves.
  let left = end - start + 1
  const stream = s.createReadStream(start, end, ac.signal)
  stream.on('data', chunk => {
    if (chunk.length > left) chunk = chunk.subarray(0, left)
    left -= chunk.length
    if (!res.write(chunk)) stream.pause()
    if (left <= 0) { stream.destroy(); res.end() }
  })
  res.on('drain', () => stream.resume())
  stream.on('end', () => res.end())
  stream.on('error', () => res.destroy())
  res.on('close', () => {
    ac.abort()
    stream.destroy()
    console.log(`stream ${id} range=${range ?? ''} done in ${Date.now() - t0} ms`)
  })
}

async function serveWeb (res, path) {
  const file = join(webDir, path === '/' ? 'index.html' : path)
  if (!file.startsWith(webDir)) return send(res, 404, 'not found')
  try {
    await readFile(file)
    res.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html' : 'application/octet-stream' })
    fsStream(file).pipe(res)
  } catch {
    send(res, 404, 'not found')
  }
}

function json (res, v) {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(v))
}

function send (res, code, text) {
  res.writeHead(code, { 'Content-Type': 'text/plain' })
  res.end(text)
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const [, kind, id] = url.pathname.split('/')
  try {
    if (kind === 'open') return await handleOpen(req, res, url)
    if (kind === 'stream') return handleStream(req, res, id)
    if (kind === 'status') return sources.has(id) ? json(res, sources.get(id).status()) : send(res, 404, 'not found')
    if (kind === 'health') return send(res, 200, 'ok')
    return await serveWeb(res, url.pathname)
  } catch (err) {
    console.error(err)
    if (!res.headersSent) send(res, 502, err.message)
  }
}).listen(Number(port), host, () => {
  console.log(`node relay on http://${args.addr} (temp dir ${dir}, rate limit ${rate} B/s)`)
})
