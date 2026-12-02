// Summarizes a collect.ts output file: hint coverage, client parse disagreements, playability guesses.
// Usage: analyze.ts <raw.json> [--samples]
import { readFileSync } from 'node:fs'

type Raw = {
  name?: string
  title?: string
  description?: string
  url?: string
  infoHash?: string
  fileIdx?: number
  behaviorHints?: { filename?: string; bingeGroup?: string; notWebReady?: boolean; videoSize?: number }
}
type Candidate = {
  label: string
  filename: string | null
  resolution: string | null
  videoCodec: string | null
  hdr: string | null
  sizeBytes: number | null
  seeders: number | null
  source: { kind: string }
}
type Entry = {
  addon: string
  title: { label: string; group: string; target: { kind: string } }
  raw?: Raw[]
  candidates?: Candidate[]
  skipped?: string
  error?: string
}

const [path, flag] = process.argv.slice(2)
const showSamples = flag === '--samples'
const { results } = JSON.parse(readFileSync(path!, 'utf8')) as { results: Entry[] }

const first = <T,>(pats: Array<[RegExp, T]>, s: string) => pats.find(([re]) => re.test(s))?.[1] ?? null
const all = <T,>(pats: Array<[RegExp, T]>, s: string) => [...new Set(pats.filter(([re]) => re.test(s)).map(([, v]) => v))]

const RES: Array<[RegExp, string]> = [
  [/\b(?:2160p|4k|uhd)\b/i, '2160p'],
  [/\b1080[pi]\b/i, '1080p'],
  [/\b720p\b/i, '720p'],
  [/\b576p\b/i, '576p'],
  [/\b480p\b/i, '480p'],
  [/\b360p\b/i, '360p'],
]
const CODEC: Array<[RegExp, string]> = [
  [/\bav1\b/i, 'av1'],
  [/\b(?:hevc|[xh]\.?265)/i, 'hevc'],
  [/\b(?:avc|[xh]\.?264)/i, 'h264'],
  [/\b(?:xvid|divx)\b/i, 'xvid'],
  [/\bvp9\b/i, 'vp9'],
  [/\bmpeg-?2\b/i, 'mpeg2'],
]
const HDR: Array<[RegExp, string]> = [
  [/\b(?:dolby[ ._-]?vision|dovi|dv)\b/i, 'dolby_vision'],
  [/\bhdr10(?:\+|plus)/i, 'hdr10plus'],
  [/\bhdr10\b/i, 'hdr10'],
  [/\bhdr\b/i, 'hdr'],
  [/\bsdr\b/i, 'sdr'],
]
const AUDIO: Array<[RegExp, string]> = [
  [/\btrue-?hd\b/i, 'truehd'],
  [/\batmos\b/i, 'atmos'],
  [/\bdts(?:-?hd|-?x|-?ma)?\b/i, 'dts'],
  [/\b(?:e-?ac-?3|ddp|dd\+|dd\s?plus)/i, 'eac3'],
  [/\b(?:ac-?3|dd(?:\s?5\.1|\s?2\.0)?)\b/i, 'ac3'],
  [/\baac/i, 'aac'],
  [/\bflac\b/i, 'flac'],
  [/\bopus\b/i, 'opus'],
  [/\bmp3\b/i, 'mp3'],
]
const RELEASE: Array<[RegExp, string]> = [
  [/\bremux\b/i, 'remux'],
  [/\b(?:blu-?ray|bdrip|brrip|bd-?rip|bdremux)\b/i, 'bluray'],
  [/\bweb-?dl\b|\bweb\b/i, 'webdl'],
  [/\bweb-?rip\b/i, 'webrip'],
  [/\bhdtv\b/i, 'hdtv'],
  [/\b(?:dvd-?rip|dvd5|dvd9|dvd)\b/i, 'dvd'],
  [/\b(?:hd-?cam|cam-?rip|cam|telesync|hdts|ts|tc|telecine)\b/i, 'cam'],
]
const UPSCALE = /\b(?:upscal\w*|ai[ ._-]?upscale\w*)\b/i
const CONTAINER_RE = /\.(mkv|mp4|m4v|avi|webm|ts|ogv|mov|wmv|mpg)\b/i
const PACK_RE = /\b(?:complete|season\s?\d+|s\d{2}\s?-\s?s?\d{2}|s\d{2}(?!e\d))\b/i

type Row = Record<string, string | number | boolean | null | string[]>
const rows: Row[] = []
const issues: Record<string, Array<{ addon: string; text: string; client: unknown; ours: unknown }>> = {}
const note = (k: string, addon: string, text: string, client: unknown, ours: unknown) =>
  (issues[k] ??= []).push({ addon, text, client, ours })

for (const e of results) {
  if (!e.raw || !e.candidates) continue
  const cands = e.candidates
  e.raw.forEach((s, i) => {
    const filename = s.behaviorHints?.filename ?? ''
    // Hint text from the add-on name line and title, plus the filename. Size and seeder line is part of title.
    const text = [s.name, s.title ?? s.description, filename].filter(Boolean).join('\n')
    const isTorrent = !!s.infoHash
    const isHttps = !!s.url?.startsWith('https:')
    const cand = cands.find((c) => {
      const src = c.source as { infoHash?: string; fileIndex?: number | null; url?: string }
      return isTorrent
        ? src.infoHash === s.infoHash?.toLowerCase() && (src.fileIndex ?? null) === (s.fileIdx ?? null)
        : src.url === s.url
    })
    const resAll = all(RES, text)
    const res = first(RES, text)
    const codec = first(CODEC, text)
    const hdr = first(HDR, text)
    const audio = all(AUDIO, text)
    const release = first(RELEASE, text)
    const container = (filename.match(CONTAINER_RE) ?? s.url?.match(CONTAINER_RE) ?? text.match(CONTAINER_RE))?.[1]?.toLowerCase() ?? null
    const pack = e.title.target.kind === 'series' && (PACK_RE.test(s.title ?? '') || /\n.*\//.test(s.title ?? ''))
    const titleLine = (s.title ?? s.description ?? '').split('\n')
    const flags = titleLine.find((l) => /\p{Regional_Indicator}{2}|Multi Audio|Dual Audio|Dubbed/u.test(l)) ?? ''
    const nameTag = (s.name ?? '').split('\n')[1] ?? ''
    const key = e.title.label.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(' ').filter((w) => w.length > 2 && !['the', 'and'].includes(w))[0] ?? ''
    const titleHit = !key || text.toLowerCase().replace(/[^a-z0-9]/g, ' ').includes(key)
    const tenBit = /\b10[ -]?bit\b/i.test(text)
    rows.push({
      addon: e.addon,
      group: e.title.group,
      kind: e.title.target.kind,
      source: isTorrent ? 'torrent' : isHttps ? 'https' : s.url ? 'other_url' : 'none',
      kept: !!cand,
      res,
      resAmbiguous: resAll.length > 1,
      upscale: UPSCALE.test(text),
      codec,
      tenBit,
      hdr,
      audio: audio[0] ?? null,
      audioAll: audio,
      release,
      container,
      size: cand?.sizeBytes ?? null,
      seeders: cand?.seeders ?? null,
      pack,
      notWebReady: s.behaviorHints?.notWebReady ?? null,
      bingeTags: s.behaviorHints?.bingeGroup ? s.behaviorHints.bingeGroup.split('|').length > 2 : false,
      filename: !!filename,
      langLine: !!flags,
      english: /\u{1F1EC}\u{1F1E7}|\beng(?:lish)?\b/iu.test(text),
      nonEnglishOnly: !!flags && !/\u{1F1EC}\u{1F1E7}/u.test(flags),
      dubbed: /dubbed|lektor|\bdub\b|mvo|dvo/i.test(text),
      nameTagRelease: first(RELEASE, nameTag),
      nameTagRes: first(RES, nameTag),
      titleHit,
    })
    if (!cand) return
    const flat = text.replace(/\n/g, ' | ')
    if (cand.resolution !== res && !(res && ['576p', '360p'].includes(res)))
      note('resolution', e.addon, flat, cand.resolution, res)
    if (res && ['576p', '360p'].includes(res) && cand.resolution === null) note('resolution_unmodelled', e.addon, flat, null, res)
    if (resAll.length > 1) note('resolution_conflict', e.addon, flat, cand.resolution, resAll)
    if (UPSCALE.test(text)) note('upscale', e.addon, flat, cand.resolution, 'upscaled')
    if (cand.videoCodec !== codec && !['xvid', 'vp9', 'mpeg2'].includes(codec ?? '')) note('codec', e.addon, flat, cand.videoCodec, codec)
    if (['xvid', 'vp9', 'mpeg2'].includes(codec ?? '')) note('codec_unmodelled', e.addon, flat, cand.videoCodec, codec)
    if ((cand.hdr ?? 'none') !== (hdr === 'sdr' || !hdr ? 'none' : hdr)) note('hdr', e.addon, flat, cand.hdr, hdr)
    if (pack) note('pack_size', e.addon, flat, cand.sizeBytes, 'season or multi-season pack')
  })
}

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '-')
function coverage(label: string, rs: Row[]) {
  const n = rs.length
  const has = (k: string) => rs.filter((r) => r[k] !== null && r[k] !== false).length
  console.log(`\n## ${label} (${n} streams)`)
  for (const k of ['res', 'codec', 'hdr', 'audio', 'release', 'container', 'size', 'seeders', 'filename', 'bingeTags']) {
    console.log(`  ${k.padEnd(10)} present ${pct(has(k), n)}`)
  }
  console.log(`  resolution conflicting ${pct(rs.filter((r) => r.resAmbiguous).length, n)}, upscaled ${pct(rs.filter((r) => r.upscale).length, n)}, 10-bit ${pct(rs.filter((r) => r.tenBit).length, n)}`)
  console.log(`  explicit SDR ${pct(rs.filter((r) => r.hdr === 'sdr').length, n)}, notWebReady set ${pct(rs.filter((r) => r.notWebReady !== null).length, n)}`)
  console.log(`  language line ${pct(rs.filter((r) => r.langLine).length, n)}, english hinted ${pct(rs.filter((r) => r.english).length, n)}, flags without english ${pct(rs.filter((r) => r.nonEnglishOnly).length, n)}, dub hinted ${pct(rs.filter((r) => r.dubbed).length, n)}`)
  console.log(`  name tag gives resolution ${pct(rs.filter((r) => r.nameTagRes).length, n)}, release ${pct(rs.filter((r) => r.nameTagRelease).length, n)}; English title word missing ${pct(rs.filter((r) => !r.titleHit).length, n)}`)
  console.log(`  kept by client ${pct(rs.filter((r) => r.kept).length, n)}`)
  const dist = (k: string) => {
    const c: Record<string, number> = {}
    for (const r of rs) c[String(r[k])] = (c[String(r[k])] ?? 0) + 1
    return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([v, x]) => `${v} ${pct(x, n)}`).join(', ')
  }
  for (const k of ['source', 'res', 'codec', 'hdr', 'audio', 'release', 'container']) console.log(`  ${k} mix: ${dist(k)}`)
}

for (const addon of [...new Set(rows.map((r) => r.addon))]) {
  const rs = rows.filter((r) => r.addon === addon)
  coverage(String(addon), rs)
  for (const g of [...new Set(rs.map((r) => r.group))]) coverage(`${addon} / ${g}`, rs.filter((r) => r.group === g))
  const ser = rs.filter((r) => r.kind === 'series')
  if (ser.length) console.log(`\n${addon}: episode streams from packs ${pct(ser.filter((r) => r.pack).length, ser.length)}`)
  const sized = rs.filter((r) => typeof r.size === 'number' && r.kind === 'movie' && !r.pack)
  const byRes: Record<string, number[]> = {}
  for (const r of sized) (byRes[String(r.res)] ??= []).push((r.size as number) / 1024 ** 3)
  for (const [res, xs] of Object.entries(byRes)) {
    xs.sort((a, b) => a - b)
    const q = (p: number) => xs[Math.floor(p * (xs.length - 1))]!.toFixed(1)
    console.log(`  movie size GiB at ${res}: n=${xs.length} p10 ${q(0.1)} median ${q(0.5)} p90 ${q(0.9)}`)
  }
  const seeds = rs.map((r) => r.seeders).filter((x): x is number => typeof x === 'number').sort((a, b) => a - b)
  if (seeds.length) {
    const q = (p: number) => seeds[Math.floor(p * (seeds.length - 1))]
    console.log(`  seeders: p10 ${q(0.1)} median ${q(0.5)} p90 ${q(0.9)}, zero ${pct(seeds.filter((s) => s === 0).length, seeds.length)}, under 5 ${pct(seeds.filter((s) => s < 5).length, seeds.length)}`)
  }
  // Rough browser guess: MP4 or WebM with H.264 or AV1 video and AAC, Opus, or MP3 audio plays everywhere.
  const play = { direct: 0, remux_only: 0, audio_transcode: 0, video_transcode: 0, unknown: 0 }
  for (const r of rs) {
    const a = (r.audioAll as string[]) ?? []
    const okVideo = r.codec === 'h264' || r.codec === 'av1'
    const okAudio = a.length === 0 ? null : a.every((x) => ['aac', 'opus', 'mp3'].includes(x))
    if (!r.codec && !r.container) play.unknown++
    else if (r.codec && !okVideo) play.video_transcode++
    else if (okAudio === false) play.audio_transcode++
    else if (r.container === 'mp4' || r.container === 'webm' || r.container === 'm4v') play.direct++
    else if (r.container === 'mkv') play.remux_only++
    else play.unknown++
  }
  console.log(`  browser guess: ${Object.entries(play).map(([k, v]) => `${k} ${pct(v, rs.length)}`).join(', ')}`)
}

console.log('\n## Client parse disagreements (client vs spike regex)')
for (const [k, xs] of Object.entries(issues)) {
  console.log(`  ${k}: ${xs.length}`)
  if (showSamples) for (const x of xs.slice(0, 6)) console.log(`    [${x.addon}] client=${JSON.stringify(x.client)} spike=${JSON.stringify(x.ours)} :: ${x.text.slice(0, 220)}`)
}
