import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { updateQualitySettings } from '#/data/cinema/quality-settings/update-quality-settings.js'
import { requireSuperAdmin } from '#/guards.js'
import type { ApiModule } from '#/server/modules.js'
import { loadQualitySettings } from '#/services/cinema-sources/index.js'

import { qualityPresetsFromWire, qualityPresetsToWire } from './convert.js'

export const module: ApiModule = {
  name: 'cinema-sources-presets',
  rpc(router, ctx) {
    router.rpc(
      CinemaSourcesService.method.getQualityPresets,
      async (_req, call) => {
        await requireSuperAdmin(call, ctx)
        const settings = await loadQualitySettings(ctx.db)
        return { presets: qualityPresetsToWire(settings) }
      },
    )

    router.rpc(
      CinemaSourcesService.method.setQualityPresets,
      async (req, call) => {
        await requireSuperAdmin(call, ctx)
        const presets = qualityPresetsFromWire(req.presets)
        const settings = await updateQualitySettings(ctx.db, presets)
        return { presets: qualityPresetsToWire(settings) }
      },
    )
  },
}
