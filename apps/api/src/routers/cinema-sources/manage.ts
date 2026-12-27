import { Code, ConnectError } from '@connectrpc/connect'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { createSource } from '#/data/cinema/source/create-source.js'
import { deleteSource } from '#/data/cinema/source/delete-source.js'
import {
  getSourceByManifestUrl,
  listSources,
} from '#/data/cinema/source/get-source.js'
import { setSourceEnabled } from '#/data/cinema/source/update-source.js'
import { makeTitlesDue } from '#/data/cinema/title-availability/update-title-availability.js'
import { isUniqueViolation } from '#/db/errors.js'
import { requireSuperAdmin } from '#/guards.js'
import {
  parseInput,
  requiredUrlSchema,
  requiredUuidSchema,
} from '#/lib/validation.js'
import type { ApiModule } from '#/server/modules.js'
import { auditActor, recordAudit } from '#/services/audit/index.js'

import { sourceExistsError, sourceToWire, withAddonErrors } from './convert.js'

const manifestUrlSchema = requiredUrlSchema('manifest_url')
const sourceIdSchema = requiredUuidSchema('source_id')

export const module: ApiModule = {
  name: 'cinema-sources-manage',
  rpc(router, ctx) {
    router.rpc(CinemaSourcesService.method.addSource, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const manifestUrl = parseInput(manifestUrlSchema, req.manifestUrl)

      if (await getSourceByManifestUrl(ctx.db, manifestUrl)) {
        throw sourceExistsError()
      }
      const manifest = await withAddonErrors(() =>
        ctx.addons.getManifest(manifestUrl),
      )

      try {
        const row = await ctx.db.transaction(async (tx) => {
          const created = await createSource(tx, {
            manifestUrl,
            name: manifest.name,
          })
          // A new source may offer titles every other source lacked.
          await makeTitlesDue(tx, 'no', new Date())
          await recordAudit(tx, auditActor(call.values, viewer), {
            action: 'cinema.source_add',
            targetType: 'source',
            targetId: created.id,
            after: { manifestUrl, name: created.name },
          })
          return created
        })
        return { source: sourceToWire(row) }
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw sourceExistsError()
        }
        throw err
      }
    })

    router.rpc(CinemaSourcesService.method.listSources, async (_req, call) => {
      await requireSuperAdmin(call, ctx)
      const rows = await listSources(ctx.db)
      return { sources: rows.map(sourceToWire) }
    })

    router.rpc(
      CinemaSourcesService.method.setSourceEnabled,
      async (req, call) => {
        const viewer = await requireSuperAdmin(call, ctx)
        const sourceId = parseInput(sourceIdSchema, req.sourceId)
        const row = await ctx.db.transaction(async (tx) => {
          const updated = await setSourceEnabled(tx, sourceId, req.enabled)
          if (!updated) {
            throw new ConnectError('no such source', Code.NotFound)
          }
          // Enabling may turn a no into a yes, and disabling a yes into a no.
          await makeTitlesDue(tx, req.enabled ? 'no' : 'yes', new Date())
          await recordAudit(tx, auditActor(call.values, viewer), {
            action: 'cinema.source_enable',
            targetType: 'source',
            targetId: sourceId,
            after: { enabled: updated.enabled },
          })
          return updated
        })
        return { source: sourceToWire(row) }
      },
    )

    router.rpc(CinemaSourcesService.method.removeSource, async (req, call) => {
      const viewer = await requireSuperAdmin(call, ctx)
      const sourceId = parseInput(sourceIdSchema, req.sourceId)
      await ctx.db.transaction(async (tx) => {
        const deleted = await deleteSource(tx, sourceId)
        if (deleted) {
          // The removed source may have been the only one offering a title.
          await makeTitlesDue(tx, 'yes', new Date())
          await recordAudit(tx, auditActor(call.values, viewer), {
            action: 'cinema.source_remove',
            targetType: 'source',
            targetId: sourceId,
            before: { manifestUrl: deleted.manifestUrl, name: deleted.name },
          })
        }
      })
      return {}
    })
  },
}
