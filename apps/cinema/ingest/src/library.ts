import {
  Code,
  ConnectError,
  createClient,
  type Client,
  type Interceptor,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { App, IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

import type { IngestConfig } from './config.js'
import {
  API_KEY_HEADER,
  MP4_MIME_TYPE,
  RPC_PREFIX,
  VTT_MIME_TYPE,
} from './constants.js'
import { FileRangeBlob } from './file-blob.js'
import type { Library } from './types.js'

export interface LibraryDeps {
  iam: Pick<
    Client<typeof IamService>,
    'getViewer' | 'prepareUpload' | 'cancelUpload'
  >
  cinema: Pick<
    Client<typeof CinemaService>,
    'addMediaFile' | 'addSubtitleTrack' | 'listSubtitleTracks'
  >
  storage: Pick<LumaVaultClient, 'upload'>
}

/**
 * The shared library through the same steps as the Portal upload queue: reserve with
 * PrepareUpload, upload to the Gateway with the ticket, then AddMediaFile.
 */
export function createLibrary(deps: LibraryDeps): Library {
  return {
    async checkSuperAdmin(signal) {
      const { user } = await deps.iam.getViewer({}, { signal })
      if (!user?.isSuperAdmin) {
        throw new Error(
          `${user?.email ?? 'this API key'} is not a Super-Admin, so it cannot add to the shared library`,
        )
      }
      return user.email
    },

    async addVideo(path, filename, { signal, onProgress, audioTracks } = {}) {
      const file = new FileRangeBlob(path, MP4_MIME_TYPE)
      const prepared = await deps.iam.prepareUpload(
        { app: App.CINEMA, sizeBytes: BigInt(file.size), sharedLibrary: true },
        { signal },
      )
      const reservationsToCancel = [prepared.reservationId]
      try {
        const object = await deps.storage.upload(file, {
          namespace: Namespace.CINEMA,
          ticket: prepared.uploadTicket,
          filename,
          mimeType: MP4_MIME_TYPE,
          signal,
          onProgress: (p) => onProgress?.(p.phase, p.percentage),
        })
        // A short object would play only partway and seeking past its end would jump to the end.
        if (object.sizeBytes !== BigInt(file.size)) {
          throw new Error(
            `stored ${object.sizeBytes} bytes of ${file.size}; keeping the source to retry`,
          )
        }

        const wireAudioTracks = []
        for (const track of audioTracks ?? []) {
          let objectId = ''
          if (track.renditionPath) {
            const audioFile = new FileRangeBlob(
              track.renditionPath,
              MP4_MIME_TYPE,
            )
            const audioPrepared = await deps.iam.prepareUpload(
              {
                app: App.CINEMA,
                sizeBytes: BigInt(audioFile.size),
                sharedLibrary: true,
              },
              { signal },
            )
            reservationsToCancel.push(audioPrepared.reservationId)
            const audioObject = await deps.storage.upload(audioFile, {
              namespace: Namespace.CINEMA,
              ticket: audioPrepared.uploadTicket,
              filename:
                track.renditionFilename ??
                `${filename}.audio.${track.streamIndex}.mp4`,
              mimeType: MP4_MIME_TYPE,
              signal,
            })
            if (audioObject.sizeBytes !== BigInt(audioFile.size)) {
              throw new Error(
                `stored ${audioObject.sizeBytes} bytes of ${audioFile.size} for audio stream ${track.streamIndex}; keeping the source to retry`,
              )
            }
            objectId = audioObject.id
          }
          wireAudioTracks.push({
            streamIndex: track.streamIndex,
            language: track.language,
            label: track.label,
            codec: track.codec,
            channels: track.channels,
            isDefault: track.isDefault,
            objectId,
          })
        }

        onProgress?.('finishing', null)
        // No signal: once the object exists, finishing beats leaving an unclaimed object behind.
        const res = await deps.cinema.addMediaFile({
          reservationId: prepared.reservationId,
          objectId: object.id,
          audioTracks: wireAudioTracks,
        })
        if (!res.file) {
          throw new Error('AddMediaFile returned no file')
        }
        return res.file.id
      } catch (err) {
        await Promise.all(
          reservationsToCancel.map((reservationId) =>
            deps.iam.cancelUpload({ reservationId }).catch(() => {}),
          ),
        )
        throw err
      }
    },

    async hasMediaFile(mediaFileId, signal) {
      try {
        await deps.cinema.listSubtitleTracks({ mediaFileId }, { signal })
        return true
      } catch (err) {
        if (err instanceof ConnectError && err.code === Code.NotFound) {
          return false
        }
        throw err
      }
    },

    async addSubtitle(input, { signal } = {}) {
      const file = new FileRangeBlob(input.vttPath, VTT_MIME_TYPE)
      if (file.size === 0) {
        throw new ConnectError('subtitle file is empty', Code.InvalidArgument)
      }
      const prepared = await deps.iam.prepareUpload(
        { app: App.CINEMA, sizeBytes: BigInt(file.size), sharedLibrary: true },
        { signal },
      )
      try {
        const object = await deps.storage.upload(file, {
          namespace: Namespace.CINEMA,
          ticket: prepared.uploadTicket,
          filename: input.filename,
          mimeType: VTT_MIME_TYPE,
          signal,
        })
        if (object.sizeBytes !== BigInt(file.size)) {
          throw new Error(
            `stored ${object.sizeBytes} bytes of ${file.size} for subtitle ${input.filename}`,
          )
        }
        // No signal: once the object exists, finishing beats leaving an unclaimed object behind.
        const res = await deps.cinema.addSubtitleTrack({
          mediaFileId: input.mediaFileId,
          reservationId: prepared.reservationId,
          objectId: object.id,
          language: input.language ?? '',
          label: input.label,
          isDefault: input.isDefault,
          isForced: input.isForced,
        })
        if (!res.track) {
          throw new Error('AddSubtitleTrack returned no track')
        }
        return res.track.id
      } catch (err) {
        await deps.iam
          .cancelUpload({ reservationId: prepared.reservationId })
          .catch(() => {})
        throw err
      }
    },
  }
}

/** A Library that signs every API call with the configured API key. */
export function createLibraryFromConfig(config: IngestConfig): Library {
  const apiKey: Interceptor = (next) => (req) => {
    req.header.set(API_KEY_HEADER, config.apiKey)
    return next(req)
  }
  const transport = createConnectTransport({
    baseUrl: `${config.apiUrl.replace(/\/+$/, '')}${RPC_PREFIX}`,
    interceptors: [apiKey],
  })
  return createLibrary({
    iam: createClient(IamService, transport),
    cinema: createClient(CinemaService, transport),
    storage: new LumaVaultClient({ baseUrl: config.gatewayUrl }),
  })
}
