import { isAbsolute, relative, resolve } from 'node:path'
import { z } from 'zod'

const schema = z.object({
  LUMAVAULT_API_URL: z.url(),
  LUMAVAULT_GATEWAY_URL: z.url(),
  LUMAVAULT_INGEST_TOKEN: z.string().trim().min(1),
  LUMAVAULT_INGEST_DIR: z.string().trim().min(1),
  LUMAVAULT_SUBTITLE_DIR: z.string().trim().min(1),
})

export interface IngestConfig {
  apiUrl: string
  gatewayUrl: string
  /** Bearer session token of a Super-Admin. */
  token: string
  /** Folder watched for new downloads. Everything ingested from it is deleted. */
  ingestDir: string
  /** Folder that keeps WebVTT subtitles per media file until the server stores them. */
  subtitleDir: string
}

/** Reads and checks config from the environment. Throws one error listing every problem. */
export function loadConfig(
  env: Record<string, string | undefined>,
): IngestConfig {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (i) => `${i.path.join('.')}: ${i.message}`,
    )
    throw new Error(`invalid config:\n  ${problems.join('\n  ')}`)
  }
  const e = parsed.data
  const ingestDir = resolve(e.LUMAVAULT_INGEST_DIR)
  const subtitleDir = resolve(e.LUMAVAULT_SUBTITLE_DIR)
  if (isInside(subtitleDir, ingestDir)) {
    throw new Error(
      'invalid config:\n  LUMAVAULT_SUBTITLE_DIR must not be inside LUMAVAULT_INGEST_DIR, which gets emptied',
    )
  }
  return {
    apiUrl: e.LUMAVAULT_API_URL,
    gatewayUrl: e.LUMAVAULT_GATEWAY_URL,
    token: e.LUMAVAULT_INGEST_TOKEN,
    ingestDir,
    subtitleDir,
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
