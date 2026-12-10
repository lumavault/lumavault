import { create } from '@bufbuild/protobuf'
import {
  DurationSchema,
  FieldMaskSchema,
  timestampDate,
} from '@bufbuild/protobuf/wkt'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'

import { authHeaders } from './auth.js'
import { getRange } from './dataplane.js'
import { gatewayChunkFetcher, verifiedStream } from './download.js'
import {
  ObjectMetadataSchema,
  StorageService,
  type ObjectMetadata,
} from './gen/lumavault/v1/storage_pb.js'
import type {
  DiskUsage,
  DownloadOptions,
  GarbageCollectionPreview,
  GarbageCollectionSweep,
  ListOptions,
  ListPage,
  LumaVaultClientOptions,
  PreparedUpload,
  PrepareUploadOptions,
  PreviewGarbageCollectionOptions,
  RequestOptions,
  RunGarbageCollectionOptions,
  UpdateFields,
  UploadInput,
  UploadOptions,
  UploadResult,
} from './types.js'
import { prepareUpload, upload } from './upload.js'
import { chunkUrl, streamUrl, type StreamUrlOptions } from './urls.js'

// Maps update() keys to the proto field paths the gateway's FieldMask expects.
const UPDATE_MASK_PATHS: Record<keyof UpdateFields, string> = {
  filename: 'filename',
  mimeType: 'mime_type',
  thumbnailChunkHash: 'thumbnail_chunk_hash',
}

/** One client per gateway. Create it once and use it for every storage call. */
export class LumaVaultClient {
  readonly #baseUrl: string
  readonly #serviceKey: string | undefined
  readonly #requestHeaders: (() => Record<string, string>) | undefined
  readonly #rpc: Client<typeof StorageService>

  constructor(options: LumaVaultClientOptions) {
    this.#baseUrl = options.baseUrl
    this.#serviceKey = options.serviceKey
    this.#requestHeaders = options.requestHeaders
    this.#rpc = createClient(
      StorageService,
      createConnectTransport({
        baseUrl: options.baseUrl,
        useBinaryFormat: true,
      }),
    )
  }

  /**
   * Chunks and hashes input locally, with no network calls, so the app's API can mint an upload
   * ticket bound to its manifest hash. Empty inputs are rejected.
   */
  prepareUpload(
    input: UploadInput,
    options?: PrepareUploadOptions,
  ): Promise<PreparedUpload> {
    return prepareUpload(input, options)
  }

  /** Sends only the chunks the gateway is missing, then commits exactly the prepared manifest. */
  async upload(
    prepared: PreparedUpload,
    options: UploadOptions,
  ): Promise<UploadResult> {
    const object = await upload(
      this.#rpc,
      this.#baseUrl,
      prepared,
      options,
      this.#headers(options.ticket),
    )
    return { ...object, url: this.streamUrl(object.id) }
  }

  /** Streams the object's bytes, failing with data_loss if any chunk or the whole file mismatches. */
  download(
    id: string,
    options: DownloadOptions = {},
  ): ReadableStream<Uint8Array> {
    const fetcher = gatewayChunkFetcher(
      this.#baseUrl,
      this.#headers(options.ticket),
    )
    return verifiedStream(this.get(id, options), fetcher, options.signal)
  }

  /** A URL for video players, byte-range readers, and browser downloads. Not hash-checked. */
  streamUrl(id: string, ticketOrOptions?: string | StreamUrlOptions): string {
    return streamUrl(this.#baseUrl, id, ticketOrOptions)
  }

  /**
   * Reads length bytes from start, fewer at the end of the object. Not hash-checked. Fails
   * with out_of_range for an empty object or a start past the end.
   */
  readRange(
    id: string,
    start: number,
    length: number,
    options: DownloadOptions = {},
  ): Promise<Uint8Array<ArrayBuffer>> {
    return getRange(
      this.#baseUrl,
      id,
      start,
      length,
      this.#headers(options.ticket),
      options.signal,
    )
  }

  /** A URL for one chunk, for example to show it in an image element. */
  chunkUrl(sha256: string, ticket?: string): string {
    return chunkUrl(this.#baseUrl, sha256, ticket)
  }

  /** The object's thumbnail URL, or null when it has none. */
  thumbnailUrl(
    object: Pick<ObjectMetadata, 'thumbnailChunkHash'>,
    ticket?: string,
  ): string | null {
    return object.thumbnailChunkHash
      ? this.chunkUrl(object.thumbnailChunkHash, ticket)
      : null
  }

  async get(
    id: string,
    options: DownloadOptions = {},
  ): Promise<ObjectMetadata> {
    const { object } = await this.#rpc.getObject(
      { objectId: id },
      { signal: options.signal, headers: this.#headers(options.ticket) },
    )
    if (!object) {
      throw new ConnectError(
        `gateway returned no object for ${id}`,
        Code.Internal,
      )
    }
    return object
  }

  /** Changes only the fields passed; the gateway's FieldMask is built from their keys. */
  async update(
    id: string,
    fields: UpdateFields,
    options: RequestOptions = {},
  ): Promise<ObjectMetadata> {
    const keys = (Object.keys(fields) as (keyof UpdateFields)[]).filter(
      (k) => fields[k] !== undefined,
    )
    const { object } = await this.#rpc.updateObjectMetadata(
      {
        object: create(ObjectMetadataSchema, { id, ...fields }),
        updateMask: create(FieldMaskSchema, {
          paths: keys.map((k) => UPDATE_MASK_PATHS[k]),
        }),
      },
      { signal: options.signal, headers: this.#headers() },
    )
    if (!object) {
      throw new ConnectError(
        `gateway returned no object for ${id}`,
        Code.Internal,
      )
    }
    return object
  }

  async delete(id: string, options: RequestOptions = {}): Promise<void> {
    await this.#rpc.deleteObject(
      { objectId: id },
      { signal: options.signal, headers: this.#headers() },
    )
  }

  /**
   * Runs one chunk garbage-collection pass on the gateway and returns how many files were
   * removed. Needs the service key.
   */
  async runGarbageCollection(
    options: RunGarbageCollectionOptions = {},
  ): Promise<number> {
    const gracePeriod =
      options.gracePeriodMs !== undefined
        ? durationFromMs(options.gracePeriodMs)
        : undefined
    const { deletedCount } = await this.#rpc.runGarbageCollection(
      { gracePeriod, allowLargeSweep: options.allowLargeSweep ?? false },
      { signal: options.signal, headers: this.#headers() },
    )
    return Number(deletedCount)
  }

  /**
   * Counts what a garbage-collection pass would delete now, and why it would be refused,
   * without deleting anything. Walks every chunk and waits while a pass runs. Needs the
   * service key.
   */
  async previewGarbageCollection(
    options: PreviewGarbageCollectionOptions = {},
  ): Promise<GarbageCollectionPreview> {
    const gracePeriod =
      options.gracePeriodMs !== undefined
        ? durationFromMs(options.gracePeriodMs)
        : undefined
    const res = await this.#rpc.previewGarbageCollection(
      { gracePeriod },
      { signal: options.signal, headers: this.#headers() },
    )
    return {
      totalChunks: res.totalChunks,
      referencedChunks: res.referencedChunks,
      deleteChunks: res.deleteChunks,
      deleteBytes: res.deleteBytes,
      refusal: res.refusal,
    }
  }

  /**
   * The gateway's last garbage-collection pass, scheduled or on demand, or undefined when none
   * has ended since the gateway started. Needs the service key.
   */
  async getLastGarbageCollection(
    options: RequestOptions = {},
  ): Promise<GarbageCollectionSweep | undefined> {
    const { lastSweep: s } = await this.#rpc.getLastGarbageCollection(
      {},
      { signal: options.signal, headers: this.#headers() },
    )
    if (!s) {
      return undefined
    }
    return {
      finishedAt: s.finishedAt ? timestampDate(s.finishedAt) : new Date(0),
      onDemand: s.onDemand,
      allowLargeSweep: s.allowLargeSweep,
      totalChunks: s.totalChunks,
      referencedChunks: s.referencedChunks,
      deleteChunks: s.deleteChunks,
      deleteBytes: s.deleteBytes,
      deletedCount: s.deletedCount,
      refusal: s.refusal,
      error: s.error,
    }
  }

  /**
   * The Gateway's disk size, free space, and reserve, plus LumaVault's bytes from its last
   * background walk. Needs the service key.
   */
  async getDiskUsage(options: RequestOptions = {}): Promise<DiskUsage> {
    const res = await this.#rpc.getDiskUsage(
      {},
      { signal: options.signal, headers: this.#headers() },
    )
    return {
      totalBytes: res.totalBytes,
      freeBytes: res.freeBytes,
      lumavaultBytes: res.lumavaultBytes,
      reserveBytes: res.reserveBytes,
      measuredAt: res.measuredAt ? timestampDate(res.measuredAt) : new Date(0),
    }
  }

  /**
   * Makes a new object with the same bytes, billed separately by whoever commits it. The
   * gateway keeps one copy of each chunk, so this writes only a new manifest. Needs the service key.
   */
  async copy(id: string): Promise<ObjectMetadata> {
    const source = await this.get(id)
    const { object } = await this.#rpc.commitObject(
      {
        namespace: source.namespace,
        filename: source.filename,
        mimeType: source.mimeType,
        sizeBytes: source.sizeBytes,
        chunkSizeBytes: source.chunkSizeBytes,
        sha256Digest: source.sha256Digest,
        chunkHashes: source.chunkHashes,
        thumbnailChunkHash: source.thumbnailChunkHash,
        skipDedup: true,
      },
      { headers: this.#headers() },
    )
    if (!object) {
      throw new ConnectError(
        `gateway returned no object for the copy of ${id}`,
        Code.Internal,
      )
    }
    return object
  }

  /** One page of objects in a namespace. */
  async list(options: ListOptions): Promise<ListPage> {
    const res = await this.#rpc.listObjects(
      {
        namespace: options.namespace,
        pageToken: options.cursor ?? '',
        pageSize: options.limit ?? 0,
      },
      { signal: options.signal, headers: this.#headers() },
    )
    const hasMore = res.nextPageToken !== ''
    return {
      objects: res.objects,
      cursor: hasMore ? res.nextPageToken : undefined,
      hasMore,
    }
  }

  #headers(ticket?: string): Record<string, string> {
    return {
      ...this.#requestHeaders?.(),
      ...authHeaders({ ticket, serviceKey: this.#serviceKey }),
    }
  }

  /** Every object in a namespace, fetching pages as the loop asks for them. */
  async *listAll(
    options: Omit<ListOptions, 'cursor'>,
  ): AsyncGenerator<ObjectMetadata> {
    let cursor: string | undefined
    do {
      const page = await this.list({ ...options, cursor })
      yield* page.objects
      cursor = page.cursor
    } while (cursor)
  }
}

function durationFromMs(ms: number) {
  const seconds = BigInt(Math.trunc(ms / 1000))
  const nanos = Math.trunc((ms % 1000) * 1_000_000)
  return create(DurationSchema, { seconds, nanos })
}
