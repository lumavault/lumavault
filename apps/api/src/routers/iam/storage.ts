import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { requireSuperAdmin } from '#/guards.js'
import type { ApiModule } from '#/server/modules.js'
import { getInstanceStorage } from '#/services/quotas/index.js'

import { instanceStorageToWire } from './convert.js'

// The instance storage limit and how the pool is shared. Super-Admin only.
export const module: ApiModule = {
  name: 'iam-storage',
  rpc(router, ctx) {
    router.rpc(IamService.method.getInstanceStorage, async (_req, call) => {
      await requireSuperAdmin(call, ctx)
      return instanceStorageToWire(await getInstanceStorage(ctx))
    })
  },
}
