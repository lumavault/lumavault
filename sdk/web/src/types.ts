import type { ChunkPlan } from './chunking/plan.js'
import type { UploadInput } from './chunking/source.js'
import type {
  GarbageCollectionRefusal,
  Namespace,
  ObjectMetadata,
} from './gen/lumavault/v1/storage_pb.js'

export type { UploadInput }

export interface LumaVaultClientOptions {
  /** Storage Gateway base URL, for example http://localhost:8080. */
  baseUrl: string
  /**
   * The gateway's internal service key, sent on every call. Server-side code in apps/api
   * only; never set this in a browser or app.
   */
  serviceKey?: string
  /**
   * Extra headers for every call, read again before each one, for example a request id that
   * ties server logs together. Credential headers set by the client win over these.
   */
  requestHeaders?: () => Record<string, string>
}

export interface UploadProgress {
  /** prepareUpload reports hashing; upload reports uploading. */
  phase: 'hashing' | 'uploading'
  loaded: number
  total: number
  /** loaded / total as a number from 0 to 100. */
  percentage: number
}

export interface PrepareUploadOptions {
  onProgress?: (progress: UploadProgress) => void
  signal?: AbortSignal
}

/**
 * A file's chunk plan and manifest hash, computed with no network calls. Ask the app's API for
 * an upload ticket bound to manifestHash, then pass this to upload unchanged.
 */
export interface PreparedUpload extends Readonly<ChunkPlan> {
  readonly input: UploadInput
  /** Lowercase hex SHA-256 of the manifest that upload will commit. */
  readonly manifestHash: string
}

export interface UploadOptions {
  namespace: Namespace
  /** Defaults to the File name. Required for a plain Blob or Uint8Array. */
  filename?: string
  /** Defaults to the Blob type. */
  mimeType?: string
  /** Chunk uploads in flight at once. Defaults to 4. */
  concurrency?: number
  onProgress?: (progress: UploadProgress) => void
  signal?: AbortSignal
  /** Upload ticket from IamService.PrepareUpload. */
  ticket?: string
}

/** The committed object plus a URL that streams it. */
export type UploadResult = ObjectMetadata & { url: string }

export interface DownloadOptions {
  signal?: AbortSignal
  /** Read ticket for this object, from the app's API. */
  ticket?: string
}

/** Options for a call that takes nothing else. */
export interface RequestOptions {
  /** Aborts the call, for example AbortSignal.timeout(ms) to bound how long it may take. */
  signal?: AbortSignal
}

export interface UpdateFields {
  filename?: string
  mimeType?: string
  thumbnailChunkHash?: string
}

export interface ListOptions {
  namespace: Namespace
  /** The cursor from a previous page. Omit for the first page. */
  cursor?: string
  /** Page size. The gateway applies its own default and maximum. */
  limit?: number
  signal?: AbortSignal
}

export interface ListPage {
  objects: ObjectMetadata[]
  /** Pass to the next list call. Undefined on the last page. */
  cursor?: string
  hasMore: boolean
}

/** The Gateway's disk: size and free space are live, lumavaultBytes is from the last walk. */
export interface DiskUsage {
  totalBytes: bigint
  /** Free space the Gateway process can write. */
  freeBytes: bigint
  /** Disk used by the whole data directory as of measuredAt. */
  lumavaultBytes: bigint
  /** Free space the Gateway keeps back from uploads. */
  reserveBytes: bigint
  measuredAt: Date
}

/** Options for a garbage-collection preview. */
export interface PreviewGarbageCollectionOptions {
  /** Same meaning and limits as RunGarbageCollectionOptions.gracePeriodMs. */
  gracePeriodMs?: number
  signal?: AbortSignal
}

/** What a garbage-collection sweep would delete, and why it would be refused. */
export interface GarbageCollectionPreview {
  /** Every stored chunk, including those still inside the grace period. */
  totalChunks: bigint
  /** Chunks at least one object still uses. */
  referencedChunks: bigint
  /** Unreferenced chunks older than the grace period, which a sweep would delete. */
  deleteChunks: bigint
  /** Total size of the chunks counted in deleteChunks. */
  deleteBytes: bigint
  /** Why a sweep without allowLargeSweep would be refused, or UNSPECIFIED if it would run. */
  refusal: GarbageCollectionRefusal
}

/** The outcome of one garbage-collection sweep, scheduled or on demand. */
export interface GarbageCollectionSweep extends GarbageCollectionPreview {
  finishedAt: Date
  /** True for a runGarbageCollection call, false for the gateway's scheduled sweep. */
  onDemand: boolean
  allowLargeSweep: boolean
  /** Files removed from disk, including those removed before a failure. */
  deletedCount: bigint
  /** Why the sweep failed for a reason other than a refusal. Empty when it did not. */
  error: string
}

export interface RunGarbageCollectionOptions {
  /**
   * Minimum chunk age in milliseconds before an unreferenced chunk or stale temp file is
   * deleted. Omit to use the gateway's configured grace period. The gateway rejects values
   * below one hour.
   */
  gracePeriodMs?: number
  /**
   * Lifts the gateway's safety checks, which refuse with failed_precondition a sweep that
   * would delete chunks while no object references any chunk, or more than half of all chunks
   * once past 100. Set it only after deleting almost everything on purpose.
   */
  allowLargeSweep?: boolean
  signal?: AbortSignal
}
