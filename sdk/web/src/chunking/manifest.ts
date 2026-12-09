import { toHex } from '../encoding.js'

/** The CommitObject fields an upload ticket's manifest hash covers. */
export interface ManifestFields {
  sizeBytes: number | bigint
  chunkSizeBytes: number
  /** Empty when the commit sets no thumbnail. */
  thumbnailChunkHash: string
  chunkHashes: string[]
}

/**
 * Hashes the manifest an upload ticket is bound to: the lowercase hex SHA-256 of
 * {"size":N,"chunk":N,"thumb":"hash or empty","chunks":["hash",...]} with no spaces, matching
 * the Gateway and sdk/testdata/manifest-vectors.json.
 */
export async function manifestHash(m: ManifestFields): Promise<string> {
  const json = `{"size":${m.sizeBytes.toString()},"chunk":${m.chunkSizeBytes},"thumb":${JSON.stringify(m.thumbnailChunkHash)},"chunks":${JSON.stringify(m.chunkHashes)}}`
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(json),
  )
  return toHex(new Uint8Array(digest))
}
