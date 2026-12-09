import { getUserById } from '#/data/auth/user/get-user.js'
import type { AuditAction } from '#/data/iam/audit-event/types.js'
import type { Db } from '#/db/index.js'
import { recordAuditAfter, type AuditActor } from '#/services/audit/index.js'
import { createAuthMiddleware, getIP, isAPIError } from 'better-auth/api'

// Endpoints whose refusal is a failed sign-in.
const SIGN_IN_PATHS = new Set([
  '/sign-in/email',
  '/passkey/verify-authentication',
])

// Endpoints that email a sign-in or reset link to the address in the body.
const LINK_REQUEST_PATHS: Record<string, AuditAction> = {
  '/sign-in/magic-link': 'auth.magic_link_request',
  '/request-password-reset': 'auth.password_reset_request',
}

interface NewSession {
  userId: string
  ipAddress?: string | null
  userAgent?: string | null
}

/**
 * Audit hooks for Better Auth. Better Auth commits on its own connections, so every row is
 * written after the fact, and a failed write never fails the sign-in.
 */
export function createAuthAudit(db: Db) {
  return {
    /** Every new session is a sign-in, whichever way it was made. */
    async sessionCreated(
      session: NewSession,
      ctx: { path?: string } | null,
    ): Promise<void> {
      const user = await getUserById(db, session.userId).catch(() => null)
      await recordAuditAfter(
        db,
        {
          actorUserId: session.userId,
          actorEmail: user?.email ?? null,
          ip: session.ipAddress ?? null,
          userAgent: session.userAgent ?? null,
        },
        {
          action: 'auth.sign_in',
          targetType: 'user',
          targetId: session.userId,
          after: { method: ctx?.path ?? null },
        },
      )
    },

    async passwordReset(
      user: { id: string; email: string },
      request: Request | undefined,
    ): Promise<void> {
      await recordAuditAfter(
        db,
        {
          actorUserId: user.id,
          actorEmail: user.email,
          ip: request ? getIP(request, {}) : null,
          userAgent: request?.headers.get('user-agent') ?? null,
        },
        {
          action: 'auth.password_reset',
          targetType: 'user',
          targetId: user.id,
        },
      )
    },

    /** Failed sign-ins and link requests, which make no session. */
    after: createAuthMiddleware(async (ctx) => {
      const failed =
        SIGN_IN_PATHS.has(ctx.path) && isAPIError(ctx.context.returned)
      const linkAction = isAPIError(ctx.context.returned)
        ? undefined
        : LINK_REQUEST_PATHS[ctx.path]
      if (!failed && !linkAction) {
        return
      }
      const body = ctx.body as { email?: unknown } | undefined
      const email =
        typeof body?.email === 'string' ? body.email.trim().toLowerCase() : null
      const found = email
        ? await ctx.context.internalAdapter
            .findUserByEmail(email)
            .catch(() => null)
        : null
      const source = ctx.request ?? ctx.headers
      const actor: AuditActor = {
        actorUserId: found?.user.id ?? null,
        actorEmail: email,
        ip: source ? getIP(source, ctx.context.options) : null,
        userAgent: ctx.headers?.get('user-agent') ?? null,
      }
      await recordAuditAfter(db, actor, {
        action: failed ? 'auth.sign_in_failed' : linkAction!,
        targetType: 'user',
        targetId: found?.user.id,
        after: { method: ctx.path },
      })
    }),
  }
}
