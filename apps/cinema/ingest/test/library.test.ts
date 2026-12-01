import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, type LibraryDeps } from '#/library.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let dir: string
let mp4: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lv-ingest-library-'))
  mp4 = join(dir, 'movie.mp4')
  await writeFile(mp4, new Uint8Array(1234))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function fakeDeps(
  overrides: {
    uploadError?: Error
    superAdmin?: boolean
    shortBy?: bigint
  } = {},
) {
  const calls: string[] = []
  const deps = {
    iam: {
      async getViewer() {
        calls.push('getViewer')
        return {
          user: {
            email: 'admin@example.com',
            isSuperAdmin: overrides.superAdmin ?? true,
          },
        }
      },
      async prepareUpload(req: { sizeBytes: bigint; sharedLibrary: boolean }) {
        calls.push(`prepareUpload ${req.sizeBytes} shared=${req.sharedLibrary}`)
        return { reservationId: 'res-1', uploadTicket: 'ticket-1' }
      },
      async cancelUpload(req: { reservationId: string }) {
        calls.push(`cancelUpload ${req.reservationId}`)
        return {}
      },
    },
    cinema: {
      async addMediaFile(req: { reservationId: string; objectId: string }) {
        calls.push(`addMediaFile ${req.reservationId} ${req.objectId}`)
        return { file: { id: 'media-1' } }
      },
    },
    storage: {
      async upload(
        blob: Blob,
        options: {
          ticket?: string
          filename?: string
          onProgress?: (p: { phase: string; percentage: number }) => void
        },
      ) {
        calls.push(`upload ${blob.size} ${options.ticket} ${options.filename}`)
        options.onProgress?.({ phase: 'hashing', percentage: 100 })
        options.onProgress?.({ phase: 'uploading', percentage: 50 })
        if (overrides.uploadError) throw overrides.uploadError
        return {
          id: 'obj-1',
          sizeBytes: BigInt(blob.size) - (overrides.shortBy ?? 0n),
        }
      },
    },
  }
  return { calls, deps: deps as unknown as LibraryDeps }
}

describe('createLibrary', () => {
  it('reserves, uploads with the ticket, and adds the file to the shared library', async () => {
    const { calls, deps } = fakeDeps()
    expect(await createLibrary(deps).addVideo(mp4, 'Movie.mp4')).toBe('media-1')
    expect(calls).toEqual([
      'prepareUpload 1234 shared=true',
      'upload 1234 ticket-1 Movie.mp4',
      'addMediaFile res-1 obj-1',
    ])
  })

  it('reports hashing, uploading, and finishing progress', async () => {
    const { deps } = fakeDeps()
    const seen: string[] = []
    await createLibrary(deps).addVideo(mp4, 'Movie.mp4', {
      onProgress: (step, percent) => seen.push(`${step} ${percent}`),
    })
    expect(seen).toEqual(['hashing 100', 'uploading 50', 'finishing null'])
  })

  it('cancels the reservation when the upload fails', async () => {
    const { calls, deps } = fakeDeps({ uploadError: new Error('gateway down') })
    await expect(
      createLibrary(deps).addVideo(mp4, 'Movie.mp4'),
    ).rejects.toThrow('gateway down')
    expect(calls.at(-1)).toBe('cancelUpload res-1')
  })

  it('refuses to add a video whose stored size differs from the file', async () => {
    const { calls, deps } = fakeDeps({ shortBy: 2n ** 32n })
    await expect(
      createLibrary(deps).addVideo(mp4, 'Movie.mp4'),
    ).rejects.toThrow('keeping the source to retry')
    expect(calls.some((c) => c.startsWith('addMediaFile'))).toBe(false)
    expect(calls.at(-1)).toBe('cancelUpload res-1')
  })

  it('accepts only a Super-Admin token', async () => {
    expect(await createLibrary(fakeDeps().deps).checkSuperAdmin()).toBe(
      'admin@example.com',
    )
    await expect(
      createLibrary(fakeDeps({ superAdmin: false }).deps).checkSuperAdmin(),
    ).rejects.toThrow('not a Super-Admin')
  })
})
