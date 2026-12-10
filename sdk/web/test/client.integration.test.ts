import {
  Code,
  ConnectError,
  GarbageCollectionRefusal,
  LumaVaultClient,
  Namespace,
  type UploadProgress,
} from '#/index.js'
import { startGateway, type TestGateway } from '#test/support/gateway.js'
import { mintTicket, TICKET_ENV } from '#test/support/tickets.js'
import { patternBytes } from '#test/support/vectors.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const MIB = 1024 * 1024

describe('LumaVaultClient against a real gateway', () => {
  let gateway: TestGateway
  let client: LumaVaultClient

  beforeAll(async () => {
    gateway = await startGateway()
    client = new LumaVaultClient({ baseUrl: gateway.baseUrl })
  }, 120_000)
  afterAll(() => gateway?.stop())

  async function readAll(
    stream: ReadableStream<Uint8Array>,
  ): Promise<Uint8Array> {
    return new Uint8Array(await new Response(stream).arrayBuffer())
  }

  it('uploads, downloads identical bytes, and reports progress', async () => {
    const bytes = patternBytes(0, 9 * MIB)
    const events: UploadProgress[] = []
    const onProgress = (p: UploadProgress) => events.push(p)
    const prepared = await client.prepareUpload(
      new File([bytes], 'movie.bin', { type: 'video/mp4' }),
      { onProgress },
    )
    const obj = await client.upload(prepared, {
      namespace: Namespace.CINEMA,
      onProgress,
    })

    expect(obj.filename).toBe('movie.bin')
    expect(obj.mimeType).toBe('video/mp4')
    expect(obj.chunkHashes).toHaveLength(3)
    expect(obj.url).toBe(client.streamUrl(obj.id))
    expect(await readAll(client.download(obj.id))).toEqual(bytes)

    expect(events[0]?.phase).toBe('hashing')
    expect(events.at(-1)).toEqual({
      phase: 'uploading',
      loaded: 9 * MIB,
      total: 9 * MIB,
      percentage: 100,
    })
  }, 30_000) // Hashing and moving 9 MiB can pass 5s on shared CI runners.

  it('reads byte ranges, across chunks and cut short at the end', async () => {
    const bytes = patternBytes(13, 9 * MIB)
    const prepared = await client.prepareUpload(new File([bytes], 'range.bin'))
    const obj = await client.upload(prepared, {
      namespace: Namespace.CINEMA,
    })
    expect(await client.readRange(obj.id, 0, 64 * 1024)).toEqual(
      bytes.slice(0, 64 * 1024),
    )
    expect(await client.readRange(obj.id, 4 * MIB - 10, 20)).toEqual(
      bytes.slice(4 * MIB - 10, 4 * MIB + 10),
    )
    expect(await client.readRange(obj.id, 9 * MIB - 5, 100)).toEqual(
      bytes.slice(9 * MIB - 5),
    )

    const past = await client
      .readRange(obj.id, 9 * MIB, 1)
      .catch((e: unknown) => e)
    expect((past as ConnectError).code).toBe(Code.OutOfRange)
    const missing = await client
      .readRange('no-such-object', 0, 1)
      .catch((e: unknown) => e)
    expect((missing as ConnectError).code).toBe(Code.NotFound)
  }, 30_000)

  it('re-uploading the same bytes sends no chunks and creates a new object', async () => {
    const bytes = patternBytes(7, 5 * MIB)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const putCount = () =>
      fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT').length

    const prepared = await client.prepareUpload(bytes)
    const first = await client.upload(prepared, {
      namespace: Namespace.PHOTOS,
      filename: 'a.jpg',
    })
    expect(putCount()).toBe(2)
    fetchSpy.mockClear()

    const events: UploadProgress[] = []
    const second = await client.upload(prepared, {
      namespace: Namespace.PHOTOS,
      filename: 'a.jpg',
      onProgress: (p) => events.push(p),
    })
    const puts = putCount()
    fetchSpy.mockRestore()

    expect(puts).toBe(0)
    expect(second.id).not.toBe(first.id)
    expect(events.find((e) => e.phase === 'uploading')?.percentage).toBe(100)
  })

  it('prepares an upload with no network calls', async () => {
    const offline = new LumaVaultClient({ baseUrl: 'http://127.0.0.1:1' })
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const prepared = await offline.prepareUpload(patternBytes(3, 5 * MIB))
    const calls = fetchSpy.mock.calls.length
    fetchSpy.mockRestore()

    expect(calls).toBe(0)
    expect(prepared.chunkHashes).toHaveLength(2)
    expect(prepared.manifestHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('requires a filename for a plain Blob', async () => {
    const prepared = await client.prepareUpload(new Blob([patternBytes(0, 10)]))
    const err = await client
      .upload(prepared, { namespace: Namespace.GAMES })
      .catch((e: unknown) => e)
    expect((err as ConnectError).code).toBe(Code.InvalidArgument)
  })

  it('gets, updates, lists, and deletes', async () => {
    const created = await Promise.all(
      [1, 2, 3].map(async (n) =>
        client.upload(await client.prepareUpload(patternBytes(n, 100 + n)), {
          namespace: Namespace.GAMES,
          filename: `save${n}.sav`,
        }),
      ),
    )
    const ids = created.map((o) => o.id)

    const updated = await client.update(ids[0]!, { filename: 'renamed.sav' })
    expect(updated.filename).toBe('renamed.sav')
    expect((await client.get(ids[0]!)).filename).toBe('renamed.sav')

    const page = await client.list({ namespace: Namespace.GAMES, limit: 2 })
    expect(page.objects).toHaveLength(2)
    expect(page.hasMore).toBe(true)
    expect(page.cursor).toBeTruthy()

    const all: string[] = []
    for await (const o of client.listAll({
      namespace: Namespace.GAMES,
      limit: 2,
    }))
      all.push(o.id)
    expect(all).toEqual(expect.arrayContaining(ids))

    await client.delete(ids[1]!)
    const err = await client.get(ids[1]!).catch((e: unknown) => e)
    expect((err as ConnectError).code).toBe(Code.NotFound)
  })

  it('adds Content-Disposition attachment only when streamUrl has download enabled', async () => {
    const bytes = patternBytes(21, 1024)
    const prepared = await client.prepareUpload(
      new File([bytes], 'clip.mp4', { type: 'video/mp4' }),
    )
    const obj = await client.upload(prepared, { namespace: Namespace.CINEMA })

    const inline = await fetch(client.streamUrl(obj.id))
    expect(inline.status).toBe(200)
    expect(inline.headers.get('content-disposition')).toBeNull()

    const attachment = await fetch(client.streamUrl(obj.id, { download: true }))
    expect(attachment.status).toBe(200)
    expect(attachment.headers.get('content-disposition')).toBe(
      'attachment; filename=clip.mp4',
    )
    expect(new Uint8Array(await attachment.arrayBuffer())).toEqual(bytes)
  })

  it('triggers an attachment download with a signed download URL', async () => {
    const signedGateway = await startGateway(TICKET_ENV)
    try {
      const signedClient = new LumaVaultClient({
        baseUrl: signedGateway.baseUrl,
      })
      const bytes = patternBytes(34, 1024)
      const prepared = await signedClient.prepareUpload(
        new File([bytes], 'movie.mp4', { type: 'video/mp4' }),
      )
      const obj = await signedClient.upload(prepared, {
        namespace: Namespace.CINEMA,
        ticket: mintTicket({
          k: 'up',
          ns: Namespace.CINEMA,
          max: bytes.length,
          man: prepared.manifestHash,
        }),
      })

      const unauth = await fetch(
        signedClient.streamUrl(obj.id, { download: true }),
      )
      expect(unauth.status).toBe(401)

      const read = mintTicket({ k: 'rd', obj: obj.id })
      const res = await fetch(
        signedClient.streamUrl(obj.id, { ticket: read, download: true }),
      )
      expect(res.status).toBe(200)
      expect(res.headers.get('content-disposition')).toBe(
        'attachment; filename=movie.mp4',
      )
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes)
    } finally {
      signedGateway.stop()
    }
  }, 120_000)

  it('reports disk usage once the first walk finishes', async () => {
    const disk = await vi.waitFor(() => client.getDiskUsage(), {
      timeout: 10_000,
    })
    expect(disk.totalBytes).toBeGreaterThan(0n)
    expect(disk.freeBytes).toBeLessThanOrEqual(disk.totalBytes)
    expect(disk.measuredAt.getTime()).toBeGreaterThan(0)
  })

  it('runs garbage collection and rejects a grace below the minimum', async () => {
    // A fresh Gateway so chunks left by other tests do not change the count.
    const devGateway = await startGateway({
      ...TICKET_ENV,
      LUMAVAULT_GC_INTERVAL: '0',
    })
    try {
      const serviceClient = new LumaVaultClient({
        baseUrl: devGateway.baseUrl,
        serviceKey: TICKET_ENV.LUMAVAULT_SERVICE_KEY,
      })
      const bytes = patternBytes(55, 1024)
      const prepared = await serviceClient.prepareUpload(
        new File([bytes], 'temp.mp4', { type: 'video/mp4' }),
      )
      const obj = await serviceClient.upload(prepared, {
        namespace: Namespace.CINEMA,
      })
      await serviceClient.delete(obj.id)

      expect(await serviceClient.runGarbageCollection()).toBe(0)
      expect(
        await serviceClient.runGarbageCollection({
          gracePeriodMs: 60 * 60 * 1000,
        }),
      ).toBe(0)
      expect(
        await serviceClient.runGarbageCollection({ allowLargeSweep: true }),
      ).toBe(0)
      const last = await serviceClient.getLastGarbageCollection()
      expect(last).toMatchObject({
        onDemand: true,
        allowLargeSweep: true,
        deletedCount: 0n,
        refusal: GarbageCollectionRefusal.UNSPECIFIED,
        error: '',
      })
      expect(last!.totalChunks).toBeGreaterThan(0n)
      expect(await serviceClient.previewGarbageCollection()).toMatchObject({
        deleteChunks: 0n,
        deleteBytes: 0n,
        refusal: GarbageCollectionRefusal.UNSPECIFIED,
      })
      await expect(
        serviceClient.previewGarbageCollection({ gracePeriodMs: 0 }),
      ).rejects.toMatchObject({ code: Code.InvalidArgument })
      await expect(
        serviceClient.runGarbageCollection({ gracePeriodMs: 0 }),
      ).rejects.toMatchObject({ code: Code.InvalidArgument })
    } finally {
      devGateway.stop()
    }
  }, 120_000)
})
