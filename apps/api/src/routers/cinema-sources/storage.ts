import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { getDownloadJobInFlightBytes } from '#/data/cinema/download-job/get-download-job-in-flight-bytes.js'
import { requireSuperAdmin } from '#/guards.js'
import { parseNonNegativeBigint } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import {
  getCinemaLibraryStorage,
  setCinemaLibraryCap,
} from '#/services/quotas/index.js'

import { libraryStorageToWire } from './convert.js'

export const module: ApiModule = {
  name: 'cinema-sources-storage',
  // Downloads with no stored file yet count toward the shared library cap.
  appData: {
    app: 'cinema',
    sharedLibraryInFlightBytes: getDownloadJobInFlightBytes,
  },
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.getLibraryStorage,
      async (_req, call) => {
        await requireSuperAdmin(call, ctx)
        const storage = await getCinemaLibraryStorage(ctx)
        return { storage: libraryStorageToWire(storage) }
      },
    )

    router.rpc(
      CinemaSourcesService.method.setLibraryStorageCap,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const capBytes =
          req.capBytes === undefined
            ? null
            : parseNonNegativeBigint(req.capBytes, 'cap_bytes')
        const storage = await setCinemaLibraryCap(ctx, capBytes)
        return { storage: libraryStorageToWire(storage) }
      },
    )
  },
}
