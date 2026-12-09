import { timestampDate } from '@bufbuild/protobuf/wkt'
import {
  Code,
  ConnectError,
  LumaVaultClient,
  type DiskUsage,
  type Namespace,
  type ObjectMetadata,
  type RunGarbageCollectionOptions,
} from '@lumavault/sdk'

export type { DiskUsage }

/** What the API needs to know about a stored object to bill it and check its type. */
export interface StoredObject {
  id: string
  /** Storage Namespace enum value. */
  namespace: number
  sizeBytes: bigint
  sha256Digest: string
  /** Empty when the uploader gave none. */
  mimeType: string
  /** Empty when the uploader gave none. */
  filename: string
  /** When the Gateway committed the object. Null when it sent no commit time. */
  createdAt: Date | null
}

/** One object from a namespace listing. */
export interface ListedObject {
  id: string
  /** Null when the Gateway sent no commit time. */
  createdAt: Date | null
}

/** One page of a namespace listing, newest first. */
export interface ObjectPage {
  objects: ListedObject[]
  /** Pass to the next call. Undefined on the last page. */
  cursor?: string
}

/** Input for uploading a small server-held file as one Gateway object. */
export interface UploadObjectInput {
  bytes: Uint8Array
  /** Storage Namespace enum value. */
  namespace: number
  filename: string
  mimeType: string
}

/**
 * The API's server-to-server view of the Storage Gateway. Every call carries the internal
 * service key, so it can read, write, update, and delete any object.
 */
export interface StorageGateway {
  /** The object, or null when the Gateway has no such object. */
  stat(objectId: string): Promise<StoredObject | null>
  /**
   * Up to maxBytes from the start of an object, fewer when it is smaller, and empty when it
   * is empty. Null when the Gateway has no such object. The bytes are not hash-checked.
   */
  readHead(objectId: string, maxBytes: number): Promise<Uint8Array | null>
  /** Uploads a byte buffer as a new object with the service key. */
  upload(input: UploadObjectInput): Promise<StoredObject>
  /** One page of a namespace, newest first, of up to limit objects or the Gateway's default. */
  listObjects(
    namespace: number,
    options?: { cursor?: string; limit?: number },
  ): Promise<ObjectPage>
  /** Deletes an object's manifest. Deleting an object that is already gone succeeds. */
  delete(objectId: string): Promise<void>
  /** Points an object at a thumbnail chunk that is already uploaded. */
  setThumbnail(objectId: string, chunkSha256: string): Promise<void>
  /** The Gateway's disk size, free space, and reserve. */
  getDiskUsage(): Promise<DiskUsage>
  /** Runs one chunk GC pass on the Gateway and returns how many files were removed. */
  runGarbageCollection(options?: RunGarbageCollectionOptions): Promise<number>
}

export function createStorageGateway(options: {
  baseUrl: string
  serviceKey: string
}): StorageGateway {
  const client = new LumaVaultClient({
    baseUrl: options.baseUrl,
    serviceKey: options.serviceKey,
  })
  return {
    async stat(objectId) {
      try {
        return toStored(await client.get(objectId))
      } catch (err) {
        if (ConnectError.from(err).code === Code.NotFound) {
          return null
        }
        throw err
      }
    },
    async readHead(objectId, maxBytes) {
      try {
        return await client.readRange(objectId, 0, maxBytes)
      } catch (err) {
        switch (ConnectError.from(err).code) {
          case Code.NotFound:
            return null
          // The Gateway refuses any range of an empty object.
          case Code.OutOfRange:
            return new Uint8Array(0)
          default:
            throw err
        }
      }
    },
    async upload(input) {
      const filename = input.filename.trim()
      const mimeType = input.mimeType.trim()
      if (input.bytes.byteLength === 0) {
        throw new ConnectError(
          'empty files cannot be uploaded',
          Code.InvalidArgument,
        )
      }
      if (!filename) {
        throw new ConnectError('filename is required', Code.InvalidArgument)
      }
      if (!mimeType) {
        throw new ConnectError('mimeType is required', Code.InvalidArgument)
      }
      const prepared = await client.prepareUpload(input.bytes)
      const object = await client.upload(prepared, {
        namespace: input.namespace as Namespace,
        filename,
        mimeType,
      })
      return toStored(object)
    },
    async listObjects(namespace, listOptions = {}) {
      const page = await client.list({
        namespace: namespace as Namespace,
        cursor: listOptions.cursor,
        limit: listOptions.limit,
      })
      return {
        objects: page.objects.map((o) => ({
          id: o.id,
          createdAt: commitTime(o),
        })),
        cursor: page.cursor,
      }
    },
    async delete(objectId) {
      try {
        await client.delete(objectId)
      } catch (err) {
        if (ConnectError.from(err).code !== Code.NotFound) {
          throw err
        }
      }
    },
    async setThumbnail(objectId, chunkSha256) {
      await client.update(objectId, { thumbnailChunkHash: chunkSha256 })
    },
    async getDiskUsage() {
      return client.getDiskUsage()
    },
    async runGarbageCollection(gcOptions) {
      return client.runGarbageCollection(gcOptions)
    },
  }
}

function toStored(o: ObjectMetadata): StoredObject {
  return {
    id: o.id,
    namespace: o.namespace,
    sizeBytes: o.sizeBytes,
    sha256Digest: o.sha256Digest,
    mimeType: o.mimeType,
    filename: o.filename,
    createdAt: commitTime(o),
  }
}

function commitTime(o: ObjectMetadata): Date | null {
  return o.createdAt ? timestampDate(o.createdAt) : null
}
