import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { requireSuperAdmin } from '#/guards.js'
import { parseNonNegativeBigint } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import { auditActor } from '#/services/audit/index.js'
import {
  getInstanceStorage,
  setInstanceStorageLimit,
  setSharedLibraryCap,
} from '#/services/quotas/index.js'

import { instanceStorageToWire, sharedLibraryAppFromWire } from './convert.js'

// The instance storage limit and how the pool is shared. Super-Admin only.
export const module: ApiModule = {
  name: 'iam-storage',
  rpc(router, ctx) {
    router.rpc(IamService.method.getInstanceStorage, async (_req, call) => {
      await requireSuperAdmin(call, ctx)
      return { storage: instanceStorageToWire(await getInstanceStorage(ctx)) }
    })

    router.rpc(IamService.method.setInstanceStorageLimit, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const limitBytes = parseNonNegativeBigint(req.limitBytes, 'limit_bytes')
      await setInstanceStorageLimit(
        ctx,
        limitBytes,
        auditActor(call.values, viewer),
      )
      return { storage: instanceStorageToWire(await getInstanceStorage(ctx)) }
    })

    router.rpc(IamService.method.setSharedLibraryCap, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const app = sharedLibraryAppFromWire(req.app)
      const capBytes =
        req.capBytes === undefined
          ? null
          : parseNonNegativeBigint(req.capBytes, 'cap_bytes')
      await setSharedLibraryCap(
        ctx,
        app,
        capBytes,
        auditActor(call.values, viewer),
      )
      return { storage: instanceStorageToWire(await getInstanceStorage(ctx)) }
    })
  },
}
