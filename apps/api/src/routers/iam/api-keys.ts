import { Code, ConnectError } from '@connectrpc/connect'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { generateApiKey } from '#/auth/api-keys.js'
import { createApiKey } from '#/data/iam/api-key/create-api-key.js'
import { deleteApiKey } from '#/data/iam/api-key/delete-api-key.js'
import { getApiKeys } from '#/data/iam/api-key/get-api-key.js'
import type { ApiKey } from '#/data/iam/api-key/types.js'
import { requireSession, requireSuperAdmin } from '#/guards.js'
import {
  newApiKeySchema,
  parseInput,
  requiredUuidSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import { auditActor, recordAudit } from '#/services/audit/index.js'

import { apiKeyToWire, newApiKeyFromWire } from './convert.js'

/** The parts of a key an audit row records. Never the hash. */
function apiKeyAudit(key: ApiKey) {
  return {
    name: key.name,
    shortId: key.shortId,
    ownerId: key.ownerId,
    kind: key.kind,
    expiresAt: key.expiresAt,
  }
}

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
      await ctx.db.transaction(async (tx) => {
        const created = await createApiKey(tx, {
          ...input,
          keyHash,
          shortId,
          ownerId: viewer.userId,
        })
        await recordAudit(tx, auditActor(call.values, viewer), {
          action: 'api_key.create',
          targetType: 'api_key',
          targetId: created.id,
          after: apiKeyAudit(created),
        })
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
      const viewer = await requireSession(call, ctx)
      const id = parseInput(requiredUuidSchema('api_key_id'), req.apiKeyId)
      await ctx.db.transaction(async (tx) => {
        const deleted = await deleteApiKey(tx, id)
        if (!deleted) {
          throw new ConnectError('API key not found', Code.NotFound)
        }
        await recordAudit(tx, auditActor(call.values, viewer), {
          action: 'api_key.revoke',
          targetType: 'api_key',
          targetId: id,
          before: apiKeyAudit(deleted),
        })
      })
      return {}
    })
  },
}
