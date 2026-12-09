import { basename } from 'node:path'
import {
  Code,
  ConnectError,
  createClient,
  type Client,
  type Interceptor,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace, type UploadProgress } from '@lumavault/sdk'
import {
  CinemaService,
  MediaFileFilter,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { App, IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

import type { LibraryConfig } from './config.js'
import {
  API_KEY_HEADER,
  LIST_MEDIA_FILES_PAGE_SIZE,
  MP4_MIME_TYPE,
  RPC_PREFIX,
  VTT_MIME_TYPE,
} from './constants.js'
import { FileRangeBlob } from './file-blob.js'
import type { Library, ListedMediaFile, PreparedAudioTrack } from './types.js'

export interface LibraryDeps {
  iam: Pick<
    Client<typeof IamService>,
    'getViewer' | 'prepareUpload' | 'cancelUpload'
  >
  cinema: Pick<
    Client<typeof CinemaService>,
    | 'addMediaFile'
    | 'addSubtitleTrack'
    | 'getMediaFileStream'
    | 'listMediaFiles'
    | 'listSubtitleTracks'
    | 'updateMediaFileAudio'
  >
  storage: Pick<LumaVaultClient, 'prepareUpload' | 'upload'>
}

interface WireAudioTrackInput {
  streamIndex: number
  language: string
  label: string
  codec: string
  channels: number
  isDefault: boolean
  objectId: string
  reservationId: string
}

async function uploadSharedMp4(
  deps: LibraryDeps,
  path: string,
  filename: string,
  description: string,
  reservationsToCancel: string[],
  signal?: AbortSignal,
): Promise<{ reservationId: string; objectId: string }> {
  const file = new FileRangeBlob(path, MP4_MIME_TYPE)
  const upload = await deps.storage.prepareUpload(file, { signal })
  const prepared = await deps.iam.prepareUpload(
    {
      app: App.CINEMA,
      sizeBytes: BigInt(file.size),
      sharedLibrary: true,
      manifestHash: upload.manifestHash,
    },
    { signal },
  )
  reservationsToCancel.push(prepared.reservationId)
  const object = await deps.storage.upload(upload, {
    namespace: Namespace.CINEMA,
    ticket: prepared.uploadTicket,
    filename,
    mimeType: MP4_MIME_TYPE,
    signal,
  })
  if (object.sizeBytes !== BigInt(file.size)) {
    throw new Error(
      `stored ${object.sizeBytes} bytes of ${file.size} for ${description}`,
    )
  }
  return { reservationId: prepared.reservationId, objectId: object.id }
}

async function uploadAudioRenditions(
  deps: LibraryDeps,
  audioTracks: readonly PreparedAudioTrack[],
  fallbackPrefix: string,
  reservationsToCancel: string[],
  signal?: AbortSignal,
): Promise<WireAudioTrackInput[]> {
  const wireAudioTracks: WireAudioTrackInput[] = []
  for (const track of audioTracks) {
    let objectId = ''
    let reservationId = ''
    if (track.renditionPath) {
      const uploaded = await uploadSharedMp4(
        deps,
        track.renditionPath,
        track.renditionFilename ??
          `${fallbackPrefix}.audio.${track.streamIndex}.mp4`,
        `audio stream ${track.streamIndex}; keeping the source to retry`,
        reservationsToCancel,
        signal,
      )
      objectId = uploaded.objectId
      reservationId = uploaded.reservationId
    }
    wireAudioTracks.push({
      streamIndex: track.streamIndex,
      language: track.language,
      label: track.label,
      codec: track.codec,
      channels: track.channels,
      isDefault: track.isDefault,
      objectId,
      reservationId,
    })
  }
  return wireAudioTracks
}

async function cancelReservationsBestEffort(
  deps: LibraryDeps,
  reservationIds: readonly string[],
): Promise<void> {
  await Promise.all(
    reservationIds.map((reservationId) =>
      deps.iam.cancelUpload({ reservationId }).catch(() => {}),
    ),
  )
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

    async addVideo(
      path,
      filename,
      { signal, onProgress, audioTracks, hlsVideoPath, hlsVideoFilename } = {},
    ) {
      const file = new FileRangeBlob(path, MP4_MIME_TYPE)
      const reportProgress = (p: UploadProgress) =>
        onProgress?.(p.phase, p.percentage)
      const upload = await deps.storage.prepareUpload(file, {
        signal,
        onProgress: reportProgress,
      })
      const prepared = await deps.iam.prepareUpload(
        {
          app: App.CINEMA,
          sizeBytes: BigInt(file.size),
          sharedLibrary: true,
          manifestHash: upload.manifestHash,
        },
        { signal },
      )
      const reservationsToCancel = [prepared.reservationId]
      try {
        const object = await deps.storage.upload(upload, {
          namespace: Namespace.CINEMA,
          ticket: prepared.uploadTicket,
          filename,
          mimeType: MP4_MIME_TYPE,
          signal,
          onProgress: reportProgress,
        })
        // A short object would play only partway and seeking past its end would jump to the end.
        if (object.sizeBytes !== BigInt(file.size)) {
          throw new Error(
            `stored ${object.sizeBytes} bytes of ${file.size}; keeping the source to retry`,
          )
        }

        let hlsVideoReservationId = ''
        let hlsVideoObjectId = ''
        if (hlsVideoPath) {
          const uploaded = await uploadSharedMp4(
            deps,
            hlsVideoPath,
            hlsVideoFilename ?? basename(hlsVideoPath),
            'HLS video; keeping the source to retry',
            reservationsToCancel,
            signal,
          )
          hlsVideoReservationId = uploaded.reservationId
          hlsVideoObjectId = uploaded.objectId
        }

        const wireAudioTracks = await uploadAudioRenditions(
          deps,
          audioTracks ?? [],
          filename,
          reservationsToCancel,
          signal,
        )

        onProgress?.('finishing', null)
        // No signal: once the object exists, finishing beats leaving an unclaimed object behind.
        const res = await deps.cinema.addMediaFile({
          reservationId: prepared.reservationId,
          objectId: object.id,
          hlsVideoReservationId,
          hlsVideoObjectId,
          audioTracks: wireAudioTracks,
        })
        if (!res.file) {
          throw new Error('AddMediaFile returned no file')
        }
        return res.file.id
      } catch (err) {
        await cancelReservationsBestEffort(deps, reservationsToCancel)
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
      const upload = await deps.storage.prepareUpload(file, { signal })
      const prepared = await deps.iam.prepareUpload(
        {
          app: App.CINEMA,
          sizeBytes: BigInt(file.size),
          sharedLibrary: true,
          manifestHash: upload.manifestHash,
        },
        { signal },
      )
      try {
        const object = await deps.storage.upload(upload, {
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
        await cancelReservationsBestEffort(deps, [prepared.reservationId])
        throw err
      }
    },

    async listMediaFiles({ signal } = {}) {
      const files: ListedMediaFile[] = []
      let pageToken = ''
      do {
        const page = await deps.cinema.listMediaFiles(
          {
            filter: MediaFileFilter.ALL,
            pageSize: LIST_MEDIA_FILES_PAGE_SIZE,
            pageToken,
          },
          { signal },
        )
        for (const file of page.files) {
          files.push({
            id: file.id,
            objectId: file.objectId,
            filename: file.filename,
            sizeBytes: file.sizeBytes,
          })
        }
        pageToken = page.nextPageToken
      } while (pageToken)
      return files
    },

    async getMediaFileStream(mediaFileId, signal) {
      const res = await deps.cinema.getMediaFileStream(
        { mediaFileId },
        { signal },
      )
      return {
        url: res.url,
        audioTracks: res.audioTracks,
        hasHlsVideo: res.hasHlsVideo,
      }
    },

    async updateMediaFileAudio(input, { signal } = {}) {
      const reservationsToCancel: string[] = []
      try {
        let reservationId = ''
        let objectId = ''
        if (input.videoPath) {
          const uploaded = await uploadSharedMp4(
            deps,
            input.videoPath,
            input.videoFilename ?? basename(input.videoPath),
            'replacement video',
            reservationsToCancel,
            signal,
          )
          reservationId = uploaded.reservationId
          objectId = uploaded.objectId
        }

        let hlsVideoReservationId = ''
        let hlsVideoObjectId = ''
        if (input.hlsVideoPath) {
          const uploaded = await uploadSharedMp4(
            deps,
            input.hlsVideoPath,
            input.hlsVideoFilename ?? basename(input.hlsVideoPath),
            'HLS video',
            reservationsToCancel,
            signal,
          )
          hlsVideoReservationId = uploaded.reservationId
          hlsVideoObjectId = uploaded.objectId
        }

        const wireAudioTracks = await uploadAudioRenditions(
          deps,
          input.audioTracks,
          input.videoFilename ?? input.hlsVideoFilename ?? input.mediaFileId,
          reservationsToCancel,
          signal,
        )

        // No signal: once replacement objects exist, finishing beats leaving them unclaimed.
        const res = await deps.cinema.updateMediaFileAudio({
          mediaFileId: input.mediaFileId,
          reservationId,
          objectId,
          hlsVideoReservationId,
          hlsVideoObjectId,
          audioTracks: wireAudioTracks,
        })
        if (!res.file) {
          throw new Error('UpdateMediaFileAudio returned no file')
        }
      } catch (err) {
        await cancelReservationsBestEffort(deps, reservationsToCancel)
        throw err
      }
    },
  }
}

/** A Library that signs every API call with the configured API key. */
export function createLibraryFromConfig(config: LibraryConfig): Library {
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
