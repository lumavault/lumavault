import {
  createClient,
  type Client,
  type Interceptor,
} from '@connectrpc/connect'
import { createConnectTransport } from '@connectrpc/connect-web'
import { LumaVaultClient, Namespace } from '@lumavault/sdk'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { App, IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

import type { IngestConfig } from './config.js'
import { MP4_MIME_TYPE, RPC_PREFIX } from './constants.js'
import { FileRangeBlob } from './file-blob.js'
import type { Library } from './types.js'

export interface LibraryDeps {
  iam: Pick<
    Client<typeof IamService>,
    'getViewer' | 'prepareUpload' | 'cancelUpload'
  >
  cinema: Pick<Client<typeof CinemaService>, 'addMediaFile'>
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
          `${user?.email ?? 'this token'} is not a Super-Admin, so it cannot add to the shared library`,
        )
      }
      return user.email
    },

    async addVideo(path, filename, { signal, onProgress } = {}) {
      const file = new FileRangeBlob(path, MP4_MIME_TYPE)
      const prepared = await deps.iam.prepareUpload(
        { app: App.CINEMA, sizeBytes: BigInt(file.size), sharedLibrary: true },
        { signal },
      )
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
        onProgress?.('finishing', null)
        // No signal: once the object exists, finishing beats leaving an unclaimed object behind.
        const res = await deps.cinema.addMediaFile({
          reservationId: prepared.reservationId,
          objectId: object.id,
        })
        if (!res.file) {
          throw new Error('AddMediaFile returned no file')
        }
        return res.file.id
      } catch (err) {
        await deps.iam
          .cancelUpload({ reservationId: prepared.reservationId })
          .catch(() => {})
        throw err
      }
    },
  }
}

/** A Library that signs every API call with the configured bearer token. */
export function createLibraryFromConfig(config: IngestConfig): Library {
  const bearer: Interceptor = (next) => (req) => {
    req.header.set('Authorization', `Bearer ${config.token}`)
    return next(req)
  }
  const transport = createConnectTransport({
    baseUrl: `${config.apiUrl.replace(/\/+$/, '')}${RPC_PREFIX}`,
    interceptors: [bearer],
  })
  return createLibrary({
    iam: createClient(IamService, transport),
    cinema: createClient(CinemaService, transport),
    storage: new LumaVaultClient({ baseUrl: config.gatewayUrl }),
  })
}
