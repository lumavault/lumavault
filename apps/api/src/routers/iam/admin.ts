import { Code, ConnectError } from '@connectrpc/connect'
import {
  IamService,
  type Allowance,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { getUsers } from '#/data/auth/user/get-user.js'
import { createHouseholdInvite } from '#/data/iam/household-invite/create-household-invite.js'
import {
  getHouseholdInviteForUpdate,
  getOpenHouseholdInvites,
} from '#/data/iam/household-invite/get-household-invite.js'
import {
  revokeHouseholdInvite,
  revokeUnusedHouseholdInvitesByEmail,
} from '#/data/iam/household-invite/update-household-invite.js'
import { getHouseholdForUpdate } from '#/data/iam/household/get-household.js'
import type { AllowancePatch, Household } from '#/data/iam/household/types.js'
import { updateHouseholdAllowance } from '#/data/iam/household/update-household.js'
import type { DbOrTx } from '#/db/index.js'
import { requireSuperAdmin } from '#/guards.js'
import {
  DEFAULT_MEMBER_LIMIT,
  HOUSEHOLD_INVITE_TTL_MS,
  MAX_MEMBER_LIMIT,
  MAX_STORAGE_CAP_BYTES,
} from '#/iam/constants.js'
import { log } from '#/lib/logger.js'
import { paged } from '#/lib/paging.js'
import { hashSecret, newSecret } from '#/lib/secrets.js'
import { emailSchema, uuidSchema } from '#/lib/validation.js'
import { HOUSEHOLD_INVITE_PATH } from '#/routes.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import { auditActor, recordAudit } from '#/services/audit/index.js'
import {
  getHouseholdSummaries,
  getHouseholdView,
} from '#/services/households/index.js'
import { refuseCapBelowHeld } from '#/services/quotas/index.js'

import {
  appsFromWire,
  garbageCollectionPreviewToWire,
  garbageCollectionSweepToWire,
  householdInviteToWire,
  householdSummaryToWire,
  householdViewToWire,
  required,
  userToWire,
  workerRunToWire,
  workerToWire,
} from './convert.js'

// Allowance fields, by their update_mask path.

function storageCap(bytes: bigint): bigint {
  if (bytes <= 0n || bytes > MAX_STORAGE_CAP_BYTES) {
    throw new ConnectError(
      `storage_cap_bytes must be between 1 and ${MAX_STORAGE_CAP_BYTES}`,
      Code.InvalidArgument,
    )
  }
  return bytes
}

function enabledApps(apps: Allowance['enabledApps']): Household['enabledApps'] {
  const parsed = appsFromWire(apps)
  if (parsed.length === 0) {
    throw new ConnectError(
      'enabled_apps must name at least one app',
      Code.InvalidArgument,
    )
  }
  return parsed
}

function memberLimit(limit: number): number {
  if (limit < 1 || limit > MAX_MEMBER_LIMIT) {
    throw new ConnectError(
      `member_limit must be between 1 and ${MAX_MEMBER_LIMIT}`,
      Code.InvalidArgument,
    )
  }
  return limit
}

const ALLOWANCE_FIELDS = {
  storage_cap_bytes: (a: Allowance): AllowancePatch => ({
    storageCapBytes: storageCap(a.storageCapBytes),
  }),
  enabled_apps: (a: Allowance): AllowancePatch => ({
    enabledApps: enabledApps(a.enabledApps),
  }),
  member_limit: (a: Allowance): AllowancePatch => ({
    memberLimit: memberLimit(a.memberLimit),
  }),
} as const

/** The masked allowance fields, checked. An empty mask means every field. */
function allowancePatch(
  allowance: Allowance | undefined,
  paths: string[],
): AllowancePatch {
  if (!allowance) {
    throw new ConnectError('allowance is required', Code.InvalidArgument)
  }
  const fields = paths.length > 0 ? paths : Object.keys(ALLOWANCE_FIELDS)
  let patch: AllowancePatch = {}
  for (const path of fields) {
    if (!Object.hasOwn(ALLOWANCE_FIELDS, path)) {
      throw new ConnectError(
        `update_mask has unknown path ${path}`,
        Code.InvalidArgument,
      )
    }
    patch = {
      ...patch,
      ...ALLOWANCE_FIELDS[path as keyof typeof ALLOWANCE_FIELDS](allowance),
    }
  }
  return patch
}

/** The allowance fields of a household, as audit rows record them. */
function allowanceOf(h: Household) {
  return {
    storageCapBytes: h.storageCapBytes,
    enabledApps: h.enabledApps,
    memberLimit: h.memberLimit,
  }
}

/** The household as sent on the wire. NotFound when its organization is gone. */
async function householdWire(db: DbOrTx, household: Household) {
  const view = await getHouseholdView(db, household)
  if (!view) {
    throw new ConnectError('household not found', Code.NotFound)
  }
  return householdViewToWire(view)
}

// Every call here is for the server owner only. Writes go straight to Postgres in one
// transaction, as first-run setup does, so a failure partway leaves nothing behind.
export const module: ApiModule = {
  name: 'iam-admin',
  rpc(router, ctx) {
    router.rpc(IamService.method.createHouseholdInvite, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const email = required(req.email, 'email').toLowerCase()
      if (!emailSchema.safeParse(email).success) {
        throw new ConnectError(
          'email is not a valid address',
          Code.InvalidArgument,
        )
      }
      if (!req.allowance) {
        throw new ConnectError('allowance is required', Code.InvalidArgument)
      }
      const allowance = {
        storageCapBytes: storageCap(req.allowance.storageCapBytes),
        enabledApps: enabledApps(req.allowance.enabledApps),
        memberLimit:
          req.allowance.memberLimit === 0
            ? DEFAULT_MEMBER_LIMIT
            : memberLimit(req.allowance.memberLimit),
      }
      const token = newSecret()
      const now = new Date()

      // One open invite per email, so sending again replaces a link that went astray.
      const invite = await ctx.db.transaction(async (tx) => {
        await revokeUnusedHouseholdInvitesByEmail(tx, email, now)
        const created = await createHouseholdInvite(tx, {
          ...allowance,
          tokenHash: hashSecret(token),
          email,
          note: req.note.trim(),
          createdBy: viewer.userId,
          expiresAt: new Date(now.getTime() + HOUSEHOLD_INVITE_TTL_MS),
        })
        await recordAudit(tx, auditActor(call.values, viewer), {
          action: 'household.invite_create',
          targetType: 'household_invite',
          targetId: created.id,
          after: {
            email,
            ...allowance,
            note: created.note,
            expiresAt: created.expiresAt,
          },
        })
        return created
      })

      const inviteUrl = `${ctx.config.portalUrl.replace(/\/+$/, '')}${HOUSEHOLD_INVITE_PATH}${token}`
      // The link is returned below either way, so a mail failure must not lose it.
      try {
        await ctx.email.sendHouseholdInvite(email, {
          url: inviteUrl,
          inviterName: viewer.name,
        })
      } catch (err) {
        log().error(
          { err },
          'household invite created but its email failed to send',
        )
      }
      return { invite: householdInviteToWire(invite), inviteUrl }
    })

    router.rpc(IamService.method.listHouseholdInvites, async (_req, call) => {
      await requireSuperAdmin(call, ctx)
      const invites = await getOpenHouseholdInvites(ctx.db, new Date())
      return { invites: invites.map(householdInviteToWire) }
    })

    router.rpc(IamService.method.revokeHouseholdInvite, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      if (!uuidSchema.safeParse(req.inviteId).success) {
        throw new ConnectError(
          'invite_id is not a valid ID',
          Code.InvalidArgument,
        )
      }
      await ctx.db.transaction(async (tx) => {
        const invite = await getHouseholdInviteForUpdate(tx, req.inviteId)
        if (!invite) {
          throw new ConnectError('invite not found', Code.NotFound)
        }
        if (invite.redeemedAt) {
          throw new ConnectError(
            'invite was already used',
            Code.FailedPrecondition,
          )
        }
        if (!invite.revokedAt) {
          await revokeHouseholdInvite(tx, invite.id, new Date())
          await recordAudit(tx, auditActor(call.values, viewer), {
            action: 'household.invite_revoke',
            targetType: 'household_invite',
            targetId: invite.id,
            before: { email: invite.email },
          })
        }
      })
      return {}
    })

    router.rpc(IamService.method.listHouseholds, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const now = new Date()
      const query = req.query.trim() || undefined
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) =>
          getHouseholdSummaries(ctx.db, { query, after, limit, now }),
        (s) => ({ createdAt: s.organization.createdAt, id: s.organization.id }),
      )
      return { households: rows.map(householdSummaryToWire), nextPageToken }
    })

    router.rpc(
      IamService.method.updateHouseholdAllowance,
      async (req, call) => {
        const viewer = await requireSuperAdmin(call, ctx)
        const householdId = required(req.householdId, 'household_id')
        const patch = allowancePatch(req.allowance, req.updateMask?.paths ?? [])
        // The household row lock is the one reservations take, so usage cannot grow meanwhile.
        const household = await ctx.db.transaction(async (tx) => {
          const current = await getHouseholdForUpdate(tx, householdId)
          if (!current) {
            return null
          }
          if (patch.storageCapBytes !== undefined) {
            refuseCapBelowHeld(
              patch.storageCapBytes,
              current.usedBytes + current.reservedBytes,
              'household',
            )
          }
          const updated = await updateHouseholdAllowance(tx, householdId, patch)
          if (!updated) {
            return null
          }
          await recordAudit(tx, auditActor(call.values, viewer), {
            action: 'household.allowance_update',
            householdId,
            targetType: 'household',
            targetId: householdId,
            before: allowanceOf(current),
            after: allowanceOf(updated),
          })
          return updated
        })
        if (!household) {
          throw new ConnectError('household not found', Code.NotFound)
        }
        return { household: await householdWire(ctx.db, household) }
      },
    )

    router.rpc(IamService.method.listUsers, async (req, call) => {
      await requireSuperAdmin(call, ctx)
      const query = req.query.trim() || undefined
      const { rows, nextPageToken } = await paged(
        req,
        (after, limit) => getUsers(ctx.db, { query, after, limit }),
        (u) => ({ createdAt: u.createdAt, id: u.id }),
      )
      return { users: rows.map(userToWire), nextPageToken }
    })

    router.rpc(IamService.method.listWorkers, async (_req, call) => {
      await requireSuperAdmin(call, ctx)
      return { workers: (await ctx.workers.list(ctx)).map(workerToWire) }
    })

    router.rpc(IamService.method.runWorker, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const workerId = required(req.workerId, 'worker_id')
      const { worker, run } = await ctx.workers.run(ctx, workerId, {
        ignoreGracePeriod: req.ignoreGracePeriod,
        allowLargeSweep: req.allowLargeSweep,
        actor: auditActor(call.values, viewer),
      })
      return {
        worker: workerToWire(worker),
        run: workerRunToWire(run),
      }
    })

    router.rpc(
      IamService.method.previewGarbageCollection,
      async (_req, call) => {
        await requireSuperAdmin(call, ctx)
        return garbageCollectionPreviewToWire(
          await ctx.gateway.previewGarbageCollection(),
        )
      },
    )

    router.rpc(
      IamService.method.getLastGarbageCollection,
      async (_req, call) => {
        await requireSuperAdmin(call, ctx)
        const last = await ctx.gateway.getLastGarbageCollection()
        return { lastSweep: last && garbageCollectionSweepToWire(last) }
      },
    )
  },
}
