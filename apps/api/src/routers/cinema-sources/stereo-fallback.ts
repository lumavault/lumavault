import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { signReadTicket, signUploadTicket } from '#/auth/tickets.js'
import { getAudioTrackById } from '#/data/cinema/audio/get-audio-tracks.js'
import {
  getNextStereoFallbackTracks,
  isWaitingForStereoFallback,
} from '#/data/cinema/audio/get-stereo-fallback-tracks.js'
import {
  setStereoFallback,
  setStereoFallbackFailed,
} from '#/data/cinema/audio/update-audio-track.js'
import { lockMediaFileById } from '#/data/cinema/media-file/update-media-file.js'
import { requireSuperAdmin } from '#/guards.js'
import { log } from '#/lib/logger.js'
import type { StoredObject } from '#/lib/storage-gateway.js'
import { parseInput, requiredUuidSchema } from '#/lib/validation.js'
import { isStereoAacFmp4 } from '#/routers/cinema/hls-bmff.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import {
  APP_NAMESPACE,
  checkDownloadUploadFits,
  claimServerObject,
  getCinemaLibraryStorage,
} from '#/services/quotas/index.js'
import { downloaderContact } from '#/services/status/index.js'
import { evictionShouldStart } from '#/workers/cinema-sources-eviction/index.js'

import { STEREO_FALLBACK_HEAD_BYTES } from './constants.js'
import { stereoFallbackNotWaitingError } from './convert.js'
import {
  downloaderError,
  inspectHlsCopy,
  manifestHashSchema,
  objectIdSchema,
  positiveSizeSchema,
  refuseUploads,
} from './uploads.js'

const audioTrackIdSchema = requiredUuidSchema('audio_track_id')

/**
 * Refuses a fallback the library has no room for. Past eviction's start line it would fit under
 * the cap but cost some title its file at the next sweep, so that counts as full too.
 */
async function checkFitsWithoutEviction(
  ctx: ModuleContext,
  sizeBytes: bigint,
): Promise<void> {
  const storage = await getCinemaLibraryStorage(ctx)
  const usedBytes = storage.usedBytes + sizeBytes
  if (evictionShouldStart({ ...storage, usedBytes })) {
    throw new ConnectError(
      'Cinema library storage is almost full',
      Code.ResourceExhausted,
    )
  }
  await checkDownloadUploadFits(ctx, { sizeBytes, estimateBytes: 0n })
}

/** An uploaded fallback, or an error when it is not an HLS copy with two-channel AAC. */
async function inspectStereoFallback(
  ctx: ModuleContext,
  objectId: string,
): Promise<StoredObject> {
  const stored = await inspectHlsCopy(ctx, objectId)
  const head = await ctx.gateway.readHead(objectId, STEREO_FALLBACK_HEAD_BYTES)
  if (!head || !isStereoAacFmp4(head)) {
    throw new ConnectError(
      'stereo fallbacks must be two-channel AAC',
      Code.InvalidArgument,
    )
  }
  return stored
}

/** Claims an uploaded fallback and attaches it to its track. A repeat changes nothing. */
async function addStereoFallback(
  ctx: ModuleContext,
  audioTrackId: string,
  objectId: string,
): Promise<void> {
  const track = await getAudioTrackById(ctx.db, audioTrackId)
  if (!track) {
    throw stereoFallbackNotWaitingError()
  }
  // A retry after a lost reply finds its fallback, however late it comes.
  if (track.stereoFallbackObjectId === objectId) {
    return
  }
  const stored = await inspectStereoFallback(ctx, objectId)
  await ctx.db.transaction(async (tx) => {
    // Locked, so a removal or replacement either sees the fallback and releases it, or has
    // taken the track away already. A retry racing the first call waits here too.
    await lockMediaFileById(tx, track.mediaFileId)
    const current = await getAudioTrackById(tx, audioTrackId)
    if (current?.stereoFallbackObjectId === objectId) {
      return
    }
    await claimServerObject(tx, {
      app: 'cinema',
      objectId,
      bytes: stored.sizeBytes,
    })
    if (!(await setStereoFallback(tx, audioTrackId, objectId))) {
      throw stereoFallbackNotWaitingError()
    }
  })
}

export const module: ApiModule = {
  name: 'cinema-sources-stereo-fallback',
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.claimStereoFallback,
      async (_req, call) => {
        await requireSuperAdmin(call, ctx)
        downloaderContact.record()
        const tracks = await getNextStereoFallbackTracks(ctx.db)
        return {
          tracks: tracks.map(({ id, objectId }) => ({
            audioTrackId: id,
            objectId,
            readTicket: signReadTicket(ctx.config.ticketSecret, { objectId })
              .ticket,
          })),
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.prepareStereoFallbackUpload,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const audioTrackId = parseInput(audioTrackIdSchema, req.audioTrackId)
        const sizeBytes = parseInput(positiveSizeSchema, req.sizeBytes)
        const manifestHash = parseInput(manifestHashSchema, req.manifestHash)
        if (!(await isWaitingForStereoFallback(ctx.db, audioTrackId))) {
          throw stereoFallbackNotWaitingError()
        }
        await checkFitsWithoutEviction(ctx, sizeBytes)
        const { ticket } = signUploadTicket(ctx.config.ticketSecret, {
          namespace: APP_NAMESPACE.cinema,
          maxSizeBytes: sizeBytes,
          manifestHash,
        })
        return { uploadTicket: ticket }
      },
    )

    router.rpc(
      CinemaSourcesService.method.addStereoFallback,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const audioTrackId = parseInput(audioTrackIdSchema, req.audioTrackId)
        const objectId = parseInput(objectIdSchema, req.objectId)
        try {
          await addStereoFallback(ctx, audioTrackId, objectId)
          return {}
        } catch (raw) {
          throw await refuseUploads(ctx, [objectId], raw)
        }
      },
    )

    router.rpc(
      CinemaSourcesService.method.skipStereoFallback,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const audioTrackId = parseInput(audioTrackIdSchema, req.audioTrackId)
        const error = downloaderError(req.error, 'no error given')
        if (await setStereoFallbackFailed(ctx.db, audioTrackId)) {
          log().warn(
            { audioTrackId, error },
            'no stereo fallback can be made for an audio track',
          )
        }
        return {}
      },
    )
  },
}
