import { isAbsolute, relative, resolve } from 'node:path'
import { z } from 'zod'

const librarySchema = z.object({
  LUMAVAULT_API_URL: z.url(),
  LUMAVAULT_GATEWAY_URL: z.url(),
  LUMAVAULT_INGEST_API_KEY: z.string().trim().min(1),
})

const schema = librarySchema.extend({
  LUMAVAULT_INGEST_DIR: z.string().trim().min(1),
  LUMAVAULT_SUBTITLE_DIR: z.string().trim().min(1),
})

export interface LibraryConfig {
  apiUrl: string
  gatewayUrl: string
  /** API key owned by a Super-Admin. */
  apiKey: string
}

export interface IngestConfig extends LibraryConfig {
  /** Folder watched for new downloads. Everything ingested from it is deleted. */
  ingestDir: string
  /** Folder that keeps WebVTT subtitles per media file until the server stores them. */
  subtitleDir: string
}

function formatConfigError(error: z.ZodError): Error {
  const problems = error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
  return new Error(`invalid config:\n  ${problems.join('\n  ')}`)
}

/** Reads API, Gateway, and API key settings from the environment for library CLI commands. */
export function loadLibraryConfig(
  env: Record<string, string | undefined>,
): LibraryConfig {
  const parsed = librarySchema.safeParse(env)
  if (!parsed.success) {
    throw formatConfigError(parsed.error)
  }
  const e = parsed.data
  return {
    apiUrl: e.LUMAVAULT_API_URL,
    gatewayUrl: e.LUMAVAULT_GATEWAY_URL,
    apiKey: e.LUMAVAULT_INGEST_API_KEY,
  }
}

/** Reads and checks config from the environment. Throws one error listing every problem. */
export function loadConfig(
  env: Record<string, string | undefined>,
): IngestConfig {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    throw formatConfigError(parsed.error)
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
    apiKey: e.LUMAVAULT_INGEST_API_KEY,
    ingestDir,
    subtitleDir,
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
