import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { manifestHash, type ManifestFields } from '#/chunking/manifest.js'
import { prepareUpload } from '#/upload.js'
import { patternBytes } from '#test/support/vectors.js'
import { describe, expect, it } from 'vitest'

interface ManifestVector extends ManifestFields {
  name: string
  manifestHash: string
}

const vectors = (
  JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL('../../../testdata/manifest-vectors.json', import.meta.url),
      ),
      'utf8',
    ),
    // Sizes over 2^53 must stay exact.
    (key, value, context?: { source?: string }) =>
      key === 'sizeBytes' && context?.source ? BigInt(context.source) : value,
  ) as { vectors: ManifestVector[] }
).vectors

describe('manifestHash', () => {
  for (const v of vectors) {
    it(`matches the shared vector for ${v.name}`, async () => {
      expect(await manifestHash(v)).toBe(v.manifestHash)
    })
  }
})

describe('prepareUpload', () => {
  it('hashes the plan it returns, with no thumbnail', async () => {
    const prepared = await prepareUpload(patternBytes(0, 9 * 1024 * 1024))
    expect(prepared.chunkHashes).toHaveLength(3)
    expect(prepared.manifestHash).toBe(
      await manifestHash({ ...prepared, thumbnailChunkHash: '' }),
    )
  })

  it('stops when the signal is aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      prepareUpload(patternBytes(0, 10), { signal: controller.signal }),
    ).rejects.toThrow()
  })
})
