// Saves watch progress posted to an HMAC-signed link, because a Chromecast receiver has no login.
// A link names one viewer and one title and expires with the playlist link it was made beside.
// Whoever holds it can save a position for that viewer and title until then, and nothing else.
import type { WatchProgressTarget } from '#/data/cinema/watch-progress/types.js'
import { upsertWatchProgress } from '#/data/cinema/watch-progress/update-watch-progress.js'
import { isForeignKeyViolation } from '#/db/errors.js'
import { progressLinkBodySchema } from '#/lib/validation.js'
import { CINEMA_PROGRESS_PATH } from '#/routes.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import type { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'

import {
  HLS_EXPIRES_PARAM,
  HLS_SIGNATURE_PARAM,
  PROGRESS_LINK_MAX_BODY_BYTES,
  PROGRESS_LINK_SIGNATURE_CONTEXT,
  PROGRESS_LINK_VIEWER_PARAM,
} from './constants.js'
import { hasReachedFinish } from './convert.js'
import { linkSignature, verifyLinkQuery } from './hls.js'

/** Signs a viewer and a title into a link that saves their watch progress until expiresAt. */
export type ProgressUrlSigner = (
  viewerId: string,
  target: WatchProgressTarget,
  expiresAt: Date,
) => string

function relPathOf(target: WatchProgressTarget): string {
  return `/${target.kind}/${target.id}`
}

export function createProgressUrlSigner(
  ctx: Pick<ModuleContext, 'config'>,
): ProgressUrlSigner {
  const { apiUrl, ticketSecret } = ctx.config
  return (viewerId, target, expiresAt) => {
    const relPath = relPathOf(target)
    const exp = String(Math.floor(expiresAt.getTime() / 1000))
    const query = new URLSearchParams({
      [PROGRESS_LINK_VIEWER_PARAM]: viewerId,
      [HLS_EXPIRES_PARAM]: exp,
      [HLS_SIGNATURE_PARAM]: linkSignature(
        PROGRESS_LINK_SIGNATURE_CONTEXT,
        ticketSecret,
        relPath,
        exp,
        viewerId,
      ),
    })
    return `${apiUrl}${CINEMA_PROGRESS_PATH}${relPath}?${query}`
  }
}

/** Mounts the route that saves a position and length posted to a signed progress link. */
export function mountCinemaProgressLinkRoute(
  app: Hono,
  ctx: Pick<ModuleContext, 'config' | 'db'>,
): void {
  app.post(
    `${CINEMA_PROGRESS_PATH}/:kind{movie|episode}/:id`,
    bodyLimit({ maxSize: PROGRESS_LINK_MAX_BODY_BYTES }),
    async (c) => {
      // The path only matches these two kinds.
      const target = {
        kind: c.req.param('kind'),
        id: c.req.param('id'),
      } as WatchProgressTarget
      const viewerId = c.req.query(PROGRESS_LINK_VIEWER_PARAM)
      if (!viewerId) {
        return c.body(null, 401)
      }
      const now = new Date()
      const verified = verifyLinkQuery(
        PROGRESS_LINK_SIGNATURE_CONTEXT,
        ctx.config.ticketSecret,
        relPathOf(target),
        c.req.query(HLS_EXPIRES_PARAM),
        c.req.query(HLS_SIGNATURE_PARAM),
        Math.floor(now.getTime() / 1000),
        viewerId,
      )
      if ('status' in verified) {
        return c.body(null, verified.status)
      }

      // Parsed whatever the content type, so a player may also post it as plain text.
      const report = progressLinkBodySchema.safeParse(
        await c.req.json().catch(() => undefined),
      )
      if (!report.success) {
        return c.json({ error: report.error.issues[0]?.message }, 400)
      }
      const positionMs = BigInt(report.data.positionMs)
      const durationMs = BigInt(report.data.durationMs)

      // Saved as a live report is by ReportProgress. Access to Cinema was checked when the link
      // was made, so it is not checked again here.
      const row = await upsertWatchProgress(ctx.db, {
        userId: viewerId,
        target,
        positionMs,
        durationMs,
        finished: hasReachedFinish(positionMs, durationMs),
        watchedAt: now,
        onlyIfNewer: false,
      }).catch((err: unknown) => {
        // The viewer's account was deleted after the link was made.
        if (isForeignKeyViolation(err)) {
          return null
        }
        throw err
      })
      return c.body(null, row ? 204 : 404)
    },
  )
}

export const module: ApiModule = {
  name: 'cinema-progress-link',
  http(app, ctx) {
    mountCinemaProgressLinkRoute(app, ctx)
  },
}
