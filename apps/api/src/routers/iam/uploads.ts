import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { signUploadTicket } from '#/auth/tickets.js'
import {
  requireHouseholdMember,
  requireSignedIn,
  requireSuperAdmin,
} from '#/guards.js'
import { parseInput, requiredSha256Schema } from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import {
  APP_NAMESPACE,
  CLAIMABLE_UPLOAD_APPS,
  cancelReservation,
  reserveUpload,
  type Billing,
} from '#/services/quotas/index.js'

import { appFromWire } from './convert.js'

export const module: ApiModule = {
  name: 'iam-uploads',
  rpc(router, ctx) {
    router.rpc(IamService.method.prepareUpload, async (req, call) => {
      const app = appFromWire(req.app)
      if (req.sizeBytes <= 0n) {
        throw new ConnectError(
          'size_bytes must be positive',
          Code.InvalidArgument,
        )
      }
      const manifestHash = parseInput(
        requiredSha256Schema('manifest_hash'),
        req.manifestHash,
      )

      let userId: string
      let billing: Billing
      if (req.sharedLibrary) {
        userId = (await requireSuperAdmin(call, ctx)).userId
        billing = { kind: 'shared' }
      } else {
        const { viewer, household } = await requireHouseholdMember(call, ctx)
        userId = viewer.userId
        billing = { kind: 'household', householdId: household.householdId }
      }
      if (!CLAIMABLE_UPLOAD_APPS[billing.kind].includes(app)) {
        throw new ConnectError(
          'uploads for this app and library are not supported yet',
          Code.Unimplemented,
        )
      }

      const reservation = await reserveUpload(ctx, {
        userId,
        app,
        sizeBytes: req.sizeBytes,
        billing,
      })
      const { ticket, expiresAt } = signUploadTicket(ctx.config.ticketSecret, {
        namespace: APP_NAMESPACE[app],
        maxSizeBytes: req.sizeBytes,
        manifestHash,
      })
      return {
        reservationId: reservation.reservationId,
        uploadTicket: ticket,
        expiresAt: timestampFromDate(expiresAt),
      }
    })

    router.rpc(IamService.method.cancelUpload, async (req, call) => {
      const viewer = await requireSignedIn(call, ctx)
      await cancelReservation(ctx, {
        userId: viewer.userId,
        reservationId: req.reservationId,
      })
      return {}
    })
  },
}
