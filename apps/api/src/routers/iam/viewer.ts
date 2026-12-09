import { Code, ConnectError } from '@connectrpc/connect'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { getOwnerUserId } from '#/data/auth/member/get-member.js'
import { getOrganizationById } from '#/data/auth/organization/get-organization.js'
import { getUserById } from '#/data/auth/user/get-user.js'
import {
  getHouseholdById,
  getHouseholdByUserId,
} from '#/data/iam/household/get-household.js'
import { requireSession, requireSignedIn } from '#/guards.js'
import type { ApiModule } from '#/server/modules.js'
import { requestKey } from '#/server/request.js'
import { auditActor, recordAuditAfter } from '#/services/audit/index.js'
import { APIError } from 'better-auth/api'

import {
  householdToWire,
  roleToWire,
  usageToWire,
  userToWire,
} from './convert.js'

// GetViewer uses requireSignedIn, not the household guards, so it keeps working for people
// with no household yet.
export const module: ApiModule = {
  name: 'iam-viewer',
  rpc(router, ctx) {
    router.rpc(IamService.method.getViewer, async (_req, call) => {
      const viewer = await requireSignedIn(call, ctx)
      const u = await getUserById(ctx.db, viewer.userId)
      if (!u) {
        throw new ConnectError('sign in required', Code.Unauthenticated)
      }
      const result = { user: userToWire(u) }

      const membership = await getHouseholdByUserId(ctx.db, u.id)
      if (!membership) {
        return result
      }
      const [org, household, ownerUserId] = await Promise.all([
        getOrganizationById(ctx.db, membership.householdId),
        getHouseholdById(ctx.db, membership.householdId),
        getOwnerUserId(ctx.db, membership.householdId),
      ])
      if (!org || !household) {
        return result
      }
      return {
        ...result,
        household: householdToWire(org, household, ownerUserId ?? ''),
        role: roleToWire(membership.role),
        usage: usageToWire(household),
      }
    })

    router.rpc(IamService.method.setPassword, async (req, call) => {
      const viewer = await requireSession(call, ctx)
      const headers = call.values.get(requestKey)?.headers ?? call.requestHeader
      try {
        await ctx.auth.api.setPassword({
          body: { newPassword: req.newPassword },
          headers,
        })
      } catch (err) {
        if (err instanceof APIError) {
          const code = typeof err.body?.code === 'string' ? err.body.code : ''
          if (code === 'PASSWORD_ALREADY_SET') {
            throw new ConnectError(
              'this account already has a password',
              Code.FailedPrecondition,
            )
          }
          if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') {
            throw new ConnectError(err.message, Code.InvalidArgument)
          }
        }
        throw err
      }
      // Better Auth commits the password on its own connection, so the row is written after.
      await recordAuditAfter(ctx.db, auditActor(call.values, viewer), {
        action: 'user.password_set',
        targetType: 'user',
        targetId: viewer.userId,
      })
      return {}
    })
  },
}
