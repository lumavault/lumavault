// Collects stream lists for the LUM-156 quality spike. Fetches lists only, never video.
// Usage: collect.ts <out.json> <manifestUrl> [manifestUrl...]
import { writeFile } from 'node:fs/promises'

import { createAddonClient } from '../../apps/api/src/lib/addons/index.ts'
import { TITLES } from './titles.ts'

const [outPath, ...manifestUrls] = process.argv.slice(2)
if (!outPath || manifestUrls.length === 0) {
  console.error('usage: collect.ts <out.json> <manifestUrl> [manifestUrl...]')
  process.exit(1)
}

const PAUSE_MS = 1500
const client = createAddonClient({ maxResponseBytes: 8 * 1024 * 1024 })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const results = []
for (const manifestUrl of manifestUrls) {
  const manifest = await client.getManifest(manifestUrl)
  console.error(`add-on ${manifest.name}: ${manifest.streamKinds.join(', ')}`)
  for (const title of TITLES) {
    if (!manifest.streamKinds.includes(title.target.kind)) {
      results.push({ addon: manifest.name, title, skipped: 'kind not served' })
      continue
    }
    const entry: Record<string, unknown> = { addon: manifest.name, title }
    try {
      entry.candidates = await client.getStreams(manifestUrl, title.target)
      // The client drops fields the spike needs (notWebReady, unusable streams), so read the raw list too.
      entry.raw = await fetchRaw(manifestUrl, title.target)
    } catch (err) {
      entry.error = String(err)
    }
    const n = Array.isArray(entry.candidates) ? entry.candidates.length : 0
    console.error(`  ${title.label}: ${entry.error ?? `${n} candidates`}`)
    results.push(entry)
    await sleep(PAUSE_MS)
  }
}

await writeFile(outPath, JSON.stringify({ collectedAt: new Date().toISOString(), results }, null, 1))
console.error(`wrote ${outPath}`)

async function fetchRaw(manifestUrl: string, target: (typeof TITLES)[number]['target']) {
  const id =
    target.kind === 'movie'
      ? target.imdbId
      : `${target.imdbId}:${target.season}:${target.episode}`
  const base = manifestUrl.replace(/\/manifest\.json$/, '')
  const res = await fetch(`${base}/stream/${target.kind}/${id}.json`)
  return ((await res.json()) as { streams?: unknown[] }).streams ?? []
}
