// What the downloader calls share for checking an upload and for removing a refused one.
import { Code, ConnectError } from '@connectrpc/connect'
import { isPostgresNotReady } from '#/db/errors.js'
import { MEDIA_CONTAINER_HEAD_BYTES } from '#/lib/constants.js'
import { isMp4 } from '#/lib/media-container.js'
import type { StoredObject } from '#/lib/storage-gateway.js'
import {
  nonNegativeBigintSchema,
  requiredObjectIdSchema,
  requiredSha256Schema,
} from '#/lib/validation.js'
import type { ModuleContext } from '#/server/modules.js'
import {
  APP_NAMESPACE,
  deleteUnclaimedObject,
  getLateCommitError,
} from '#/services/quotas/index.js'

import { FINISH_RETRY_CODES, MAX_DOWNLOAD_ERROR_LENGTH } from './constants.js'
import { serviceUnavailableError } from './convert.js'

export const objectIdSchema = requiredObjectIdSchema('object_id')
export const positiveSizeSchema = nonNegativeBigintSchema.min(1n, {
  error: 'size_bytes must be positive',
})
export const manifestHashSchema = requiredSha256Schema('manifest_hash')

/** A downloader's error message, trimmed to what a job keeps, or the fallback when empty. */
export function downloaderError(raw: string, fallback: string): string {
  return raw.trim().slice(0, MAX_DOWNLOAD_ERROR_LENGTH) || fallback
}

/**
 * A stored HLS copy, or an error that tells the downloader to fail it. Playback reads MP4
 * fragments, so any other container is refused.
 */
export async function inspectHlsCopy(
  ctx: ModuleContext,
  objectId: string,
): Promise<StoredObject> {
  const [stored, head] = await Promise.all([
    ctx.gateway.stat(objectId),
    ctx.gateway.readHead(objectId, MEDIA_CONTAINER_HEAD_BYTES),
  ])
  if (!stored || !head) {
    throw new ConnectError(
      'object not found on the Storage Gateway',
      Code.NotFound,
    )
  }
  if (stored.namespace !== APP_NAMESPACE.cinema) {
    throw new ConnectError(
      "object is in another app's namespace",
      Code.InvalidArgument,
    )
  }
  const late = getLateCommitError(stored)
  if (late) {
    throw late
  }
  if (!isMp4(head)) {
    throw new ConnectError('HLS copies must be MP4 files', Code.InvalidArgument)
  }
  return stored
}

/** Deletes each of the uploads that no one claimed. */
export async function deleteUnclaimedObjects(
  ctx: ModuleContext,
  objectIds: string[],
): Promise<void> {
  for (const id of new Set(objectIds)) {
    await deleteUnclaimedObject(ctx, id)
  }
}

/**
 * The error to answer a failed finish or add with, after removing its uploads. The downloader
 * retries passing errors with the same uploads, so those keep them. The orphan sweeper catches
 * a retry that gives up.
 */
export async function refuseUploads(
  ctx: ModuleContext,
  objectIds: string[],
  raw: unknown,
): Promise<unknown> {
  const err = isPostgresNotReady(raw) ? serviceUnavailableError() : raw
  if (!FINISH_RETRY_CODES.has(ConnectError.from(err).code)) {
    await deleteUnclaimedObjects(ctx, objectIds).catch(() => {})
  }
  return err
}
