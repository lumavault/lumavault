import { Code, ConnectError } from '@connectrpc/connect'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { generateApiKey } from '#/auth/api-keys.js'
import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import { deleteApiKey } from '#/data/iam/api-key/delete-api-key.js'
import { getApiKeys } from '#/data/iam/api-key/get-api-key.js'
import { requireSession, requireSuperAdmin } from '#/guards.js'
import {
  newApiKeySchema,
  parseInput,
  requiredUuidSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'

import { apiKeyToWire, newApiKeyFromWire } from './convert.js'

// Keys are managed only from a signed-in Super-Admin session, so a leaked key cannot mint
// or revoke keys. Every Super-Admin sees and can revoke every key.
export const module: ApiModule = {
  name: 'iam-api-keys',
  rpc(router, ctx) {
    router.rpc(IamService.method.createApiKey, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const viewer = await requireSession(call, ctx)
      const input = parseInput(
        newApiKeySchema(new Date()),
        newApiKeyFromWire(req),
      )
      const { key, shortId, keyHash } = generateApiKey()
      await createApiKey(ctx.db, {
        ...input,
        keyHash,
        shortId,
        ownerId: viewer.userId,
      })
      return { key }
    })

    router.rpc(IamService.method.listApiKeys, async (_req, call) => {
      await requireSuperAdmin(call, ctx)
      await requireSession(call, ctx)
      const apiKeys = await getApiKeys(ctx.db)
      return { apiKeys: apiKeys.map(apiKeyToWire) }
    })

    router.rpc(IamService.method.revokeApiKey, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      await requireSession(call, ctx)
      const id = parseInput(requiredUuidSchema('api_key_id'), req.apiKeyId)
      if (!(await deleteApiKey(ctx.db, id))) {
        throw new ConnectError('API key not found', Code.NotFound)
      }
      return {}
    })
  },
}
