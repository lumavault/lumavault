// Conversions between IamService wire types and the API's own values. Shared by the IAM
// router files; it registers no RPCs itself.
import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { GarbageCollectionRefusal as GatewayRefusal } from '@lumavault/sdk'
import {
  ApiKeyKind,
  App,
  AuditAction,
  GarbageCollectionRefusal,
  Role,
  WorkerRunStatus,
  WorkerRunTrigger,
  type ApiKeySchema,
  type AuditEventSchema,
  type CreateApiKeyRequest,
  type GarbageCollectionSweepSchema,
  type HouseholdInviteSchema,
  type HouseholdSchema,
  type HouseholdSummarySchema,
  type InstanceStorageSchema,
  type MemberInviteSchema,
  type MemberSchema,
  type PreviewGarbageCollectionResponseSchema,
  type UsageSchema,
  type UserSchema,
  type WorkerRunEntrySchema,
  type WorkerRunSchema,
  type WorkerSchema,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import {
  HOUSEHOLD_ADMIN_ROLE,
  HOUSEHOLD_MEMBER_ROLE,
  HOUSEHOLD_OWNER_ROLE,
  SUPER_ADMIN_ROLE,
  type HouseholdRole,
} from '#/auth/constants.js'
import { hasUserRole, isHouseholdRole } from '#/auth/role-checks.js'
import type { Invitation } from '#/data/auth/invitation/types.js'
import type { MemberWithUser } from '#/data/auth/member/types.js'
import type { Organization } from '#/data/auth/organization/types.js'
import type { User } from '#/data/auth/user/types.js'
import type { ApiKeyListing } from '#/data/iam/api-key/types.js'
import type {
  AuditAction as AuditActionName,
  AuditEventListItem,
} from '#/data/iam/audit-event/types.js'
import type { HouseholdInvite } from '#/data/iam/household-invite/types.js'
import type { Household } from '#/data/iam/household/types.js'
import type { WorkerRunListItem } from '#/data/iam/worker-run/types.js'
import { auditAction } from '#/db/schemas/iam.js'
import {
  API_KEY_KIND_DOWNLOADER,
  API_KEY_KIND_SUPER_ADMIN,
  type IamApp,
  type ApiKeyKind as StoredApiKeyKind,
} from '#/iam/constants.js'
import type {
  GarbageCollectionPreview,
  GarbageCollectionSweep,
} from '#/lib/storage-gateway.js'
import type {
  HouseholdSummary,
  HouseholdView,
} from '#/services/households/index.js'
import {
  SHARED_LIBRARY_APPS,
  type InstanceStorage,
} from '#/services/quotas/index.js'
import type {
  WorkerRunRecord,
  WorkerSnapshot,
} from '#/services/workers/index.js'

const APP_TO_WIRE: Record<IamApp, App> = {
  photos: App.PHOTOS,
  cinema: App.CINEMA,
  arcade: App.ARCADE,
}

export function appToWire(app: IamApp): App {
  return APP_TO_WIRE[app]
}

/** The app named by a request, rejecting APP_UNSPECIFIED and unknown values. */
export function appFromWire(app: App): IamApp {
  const found = (Object.entries(APP_TO_WIRE) as [IamApp, App][]).find(
    ([, wire]) => wire === app,
  )
  if (!found) {
    throw new ConnectError('app is required', Code.InvalidArgument)
  }
  return found[0]
}

export function appsFromWire(apps: App[]): IamApp[] {
  return [...new Set(apps.map(appFromWire))]
}

const ROLE_TO_WIRE: Record<HouseholdRole, Role> = {
  [HOUSEHOLD_OWNER_ROLE]: Role.OWNER,
  [HOUSEHOLD_ADMIN_ROLE]: Role.ADMIN,
  [HOUSEHOLD_MEMBER_ROLE]: Role.MEMBER,
}

export function roleToWire(role: HouseholdRole): Role {
  return ROLE_TO_WIRE[role]
}

/** A role someone can be invited or changed to. Owner moves only through TransferOwnership. */
export function assignableRoleFromWire(
  role: Role,
): typeof HOUSEHOLD_ADMIN_ROLE | typeof HOUSEHOLD_MEMBER_ROLE {
  if (role === Role.ADMIN) return HOUSEHOLD_ADMIN_ROLE
  if (role === Role.MEMBER) return HOUSEHOLD_MEMBER_ROLE
  throw new ConnectError('role must be Admin or Member', Code.InvalidArgument)
}

/** A required string field, trimmed. */
export function required(value: string, field: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new ConnectError(`${field} is required`, Code.InvalidArgument)
  }
  return trimmed
}

/** A user row as an IamService User. */
export function userToWire(u: User): MessageInitShape<typeof UserSchema> {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    imageUrl: u.image ?? '',
    isSuperAdmin: hasUserRole(u.role, SUPER_ADMIN_ROLE),
    createdAt: timestampFromDate(u.createdAt),
  }
}

/** A household's name and identity, its allowance row, and its Owner as an IamService Household. */
export function householdToWire(
  org: Organization,
  h: Household,
  ownerUserId: string,
): MessageInitShape<typeof HouseholdSchema> {
  return {
    id: org.id,
    name: org.name,
    allowance: {
      storageCapBytes: h.storageCapBytes,
      enabledApps: h.enabledApps.map(appToWire),
      memberLimit: h.memberLimit,
    },
    ownerUserId,
    createdAt: timestampFromDate(org.createdAt),
  }
}

/** Usage with remaining bytes floored at zero, since a cap may be lowered below usage. */
export function usageToWire(
  h: Household,
): MessageInitShape<typeof UsageSchema> {
  const left = h.storageCapBytes - h.usedBytes - h.reservedBytes
  return {
    usedBytes: h.usedBytes,
    reservedBytes: h.reservedBytes,
    remainingBytes: left > 0n ? left : 0n,
  }
}

const API_KEY_KIND_TO_WIRE: Record<StoredApiKeyKind, ApiKeyKind> = {
  [API_KEY_KIND_SUPER_ADMIN]: ApiKeyKind.SUPER_ADMIN,
  [API_KEY_KIND_DOWNLOADER]: ApiKeyKind.DOWNLOADER,
}

/** The kind named by a CreateApiKey request, rejecting API_KEY_KIND_UNSPECIFIED and unknown values. */
export function apiKeyKindFromWire(kind: ApiKeyKind): StoredApiKeyKind {
  const found = (
    Object.entries(API_KEY_KIND_TO_WIRE) as [StoredApiKeyKind, ApiKeyKind][]
  ).find(([, wire]) => wire === kind)
  if (!found) {
    throw new ConnectError('kind is required', Code.InvalidArgument)
  }
  return found[0]
}

/** A listed API key as an IamService ApiKey. The key and its hash never leave the API. */
export function apiKeyToWire({
  apiKey,
  owner,
}: ApiKeyListing): MessageInitShape<typeof ApiKeySchema> {
  return {
    id: apiKey.id,
    name: apiKey.name,
    description: apiKey.description,
    shortId: apiKey.shortId,
    owner,
    createdAt: timestampFromDate(apiKey.createdAt),
    expiresAt: apiKey.expiresAt
      ? timestampFromDate(apiKey.expiresAt)
      : undefined,
    lastUsedAt: apiKey.lastUsedAt
      ? timestampFromDate(apiKey.lastUsedAt)
      : undefined,
    kind: API_KEY_KIND_TO_WIRE[apiKey.kind],
  }
}

/** The fields of a CreateApiKey request, before validation. An unset expiry means never. */
export function newApiKeyFromWire(req: CreateApiKeyRequest) {
  return {
    name: req.name,
    description: req.description,
    expiresAt: req.expiresAt ? timestampDate(req.expiresAt) : null,
    kind: apiKeyKindFromWire(req.kind),
  }
}

/** A household creation invite row as an IamService HouseholdInvite. The secret is never stored, so never returned. */
export function householdInviteToWire(
  i: HouseholdInvite,
): MessageInitShape<typeof HouseholdInviteSchema> {
  return {
    id: i.id,
    email: i.email,
    allowance: {
      storageCapBytes: i.storageCapBytes,
      enabledApps: i.enabledApps.map(appToWire),
      memberLimit: i.memberLimit,
    },
    note: i.note,
    expiresAt: timestampFromDate(i.expiresAt),
    createdAt: timestampFromDate(i.createdAt),
  }
}

export function householdSummaryToWire(
  s: HouseholdSummary,
): MessageInitShape<typeof HouseholdSummarySchema> {
  return {
    household: householdToWire(s.organization, s.household, s.owner?.id ?? ''),
    owner: s.owner ? userToWire(s.owner) : undefined,
    usage: usageToWire(s.household),
    memberCount: s.memberCount,
    pendingInviteCount: s.pendingInviteCount,
  }
}

export function householdViewToWire(
  v: HouseholdView,
): MessageInitShape<typeof HouseholdSchema> {
  return householdToWire(v.organization, v.household, v.ownerUserId)
}

/** A stored role string as a wire Role. Unknown values become ROLE_UNSPECIFIED. */
function storedRoleToWire(role: string | null): Role {
  return role && isHouseholdRole(role) ? roleToWire(role) : Role.UNSPECIFIED
}

export function memberToWire(
  m: MemberWithUser,
): MessageInitShape<typeof MemberSchema> {
  return {
    user: userToWire(m.user),
    role: storedRoleToWire(m.member.role),
    joinedAt: timestampFromDate(m.member.createdAt),
  }
}

/** A member invitation as an IamService MemberInvite. Invitations without a role invite a Member. */
export function memberInviteToWire(
  i: Invitation,
): MessageInitShape<typeof MemberInviteSchema> {
  return {
    id: i.id,
    email: i.email,
    role: storedRoleToWire(i.role ?? HOUSEHOLD_MEMBER_ROLE),
    expiresAt: timestampFromDate(i.expiresAt),
  }
}

export function workerRunToWire(
  run: WorkerRunRecord,
): MessageInitShape<typeof WorkerRunSchema> {
  return {
    status:
      run.status === 'succeeded'
        ? WorkerRunStatus.SUCCEEDED
        : WorkerRunStatus.FAILED,
    trigger:
      run.trigger === 'scheduled'
        ? WorkerRunTrigger.SCHEDULED
        : WorkerRunTrigger.MANUAL,
    summary: run.summary,
    startedAt: timestampFromDate(run.startedAt),
    finishedAt: timestampFromDate(run.finishedAt),
    durationMs: BigInt(run.durationMs),
  }
}

export function workerToWire(
  worker: WorkerSnapshot,
): MessageInitShape<typeof WorkerSchema> {
  return {
    id: worker.id,
    name: worker.name,
    description: worker.description,
    schedule: worker.schedule,
    supportsIgnoreGracePeriod: worker.supportsIgnoreGracePeriod,
    supportsAllowLargeSweep: worker.supportsAllowLargeSweep,
    running: worker.running,
    lastRun: worker.lastRun ? workerRunToWire(worker.lastRun) : undefined,
    consecutiveFailures: worker.consecutiveFailures,
    lastSuccessAt: worker.lastSuccessAt
      ? timestampFromDate(worker.lastSuccessAt)
      : undefined,
  }
}

const REFUSAL_TO_WIRE: Record<GatewayRefusal, GarbageCollectionRefusal> = {
  [GatewayRefusal.UNSPECIFIED]: GarbageCollectionRefusal.UNSPECIFIED,
  [GatewayRefusal.NO_REFERENCES]: GarbageCollectionRefusal.NO_REFERENCES,
  [GatewayRefusal.TOO_LARGE]: GarbageCollectionRefusal.TOO_LARGE,
  [GatewayRefusal.DAMAGED_MANIFESTS]:
    GarbageCollectionRefusal.DAMAGED_MANIFESTS,
}

// An unknown refusal must never read as not refused.
function refusalToWire(r: GatewayRefusal): GarbageCollectionRefusal {
  const wire = REFUSAL_TO_WIRE[r]
  if (wire === undefined) {
    throw new ConnectError(
      `unknown garbage collection refusal ${r}`,
      Code.Internal,
    )
  }
  return wire
}

export function garbageCollectionPreviewToWire(
  p: GarbageCollectionPreview,
): MessageInitShape<typeof PreviewGarbageCollectionResponseSchema> {
  return {
    totalChunks: p.totalChunks,
    referencedChunks: p.referencedChunks,
    deleteChunks: p.deleteChunks,
    deleteBytes: p.deleteBytes,
    refusal: refusalToWire(p.refusal),
  }
}

export function garbageCollectionSweepToWire(
  s: GarbageCollectionSweep,
): MessageInitShape<typeof GarbageCollectionSweepSchema> {
  return {
    totalChunks: s.totalChunks,
    referencedChunks: s.referencedChunks,
    deleteChunks: s.deleteChunks,
    deleteBytes: s.deleteBytes,
    refusal: refusalToWire(s.refusal),
    finishedAt: timestampFromDate(s.finishedAt),
    onDemand: s.onDemand,
    allowLargeSweep: s.allowLargeSweep,
    deletedCount: s.deletedCount,
    error: s.error,
  }
}

/** The instance storage picture. Absent values stay unset on the wire. */
export function instanceStorageToWire(
  s: InstanceStorage,
): MessageInitShape<typeof InstanceStorageSchema> {
  return {
    limitBytes: s.limitBytes ?? undefined,
    poolUsedBytes: s.poolUsedBytes,
    poolRemainingBytes: s.poolRemainingBytes ?? undefined,
    disk: s.disk
      ? {
          totalBytes: s.disk.totalBytes,
          freeBytes: s.disk.freeBytes,
          lumavaultBytes: s.disk.lumavaultBytes,
          reserveBytes: s.disk.reserveBytes,
          measuredAt: timestampFromDate(s.disk.measuredAt),
          ceilingBytes: s.disk.ceilingBytes,
          holdsLimit: s.disk.holdsLimit ?? undefined,
        }
      : undefined,
    households: s.households,
    sharedLibraries: s.sharedLibraries.map((l) => ({
      app: appToWire(l.app),
      capBytes: l.capBytes ?? undefined,
      storedBytes: l.storedBytes,
      handUploadsInFlightBytes: l.handUploadsInFlightBytes,
      downloadsInFlightBytes: l.downloadsInFlightBytes,
    })),
  }
}

/** The shared library app named by a request. Only Cinema and Arcade have one. */
export function sharedLibraryAppFromWire(app: App): IamApp {
  const parsed = appFromWire(app)
  if (!SHARED_LIBRARY_APPS.includes(parsed)) {
    throw new ConnectError('app has no shared library', Code.InvalidArgument)
  }
  return parsed
}

// Audit actions pair by name: household.allowance_update is AUDIT_ACTION_HOUSEHOLD_ALLOWANCE_UPDATE.
const AUDIT_ACTION_TO_WIRE = new Map<AuditActionName, AuditAction>(
  auditAction.enumValues.map((name) => [
    name,
    AuditAction[
      name.toUpperCase().replace('.', '_') as keyof typeof AuditAction
    ],
  ]),
)
const AUDIT_ACTION_FROM_WIRE = new Map(
  [...AUDIT_ACTION_TO_WIRE].map(([name, wire]) => [wire, name]),
)

export function auditActionToWire(action: AuditActionName): AuditAction {
  return AUDIT_ACTION_TO_WIRE.get(action) ?? AuditAction.UNSPECIFIED
}

/** The stored action name for a wire filter. Undefined for UNSPECIFIED, which matches every action. */
export function auditActionFromWire(
  action: AuditAction,
): AuditActionName | undefined {
  if (action === AuditAction.UNSPECIFIED) {
    return undefined
  }
  const name = AUDIT_ACTION_FROM_WIRE.get(action)
  if (!name) {
    throw new ConnectError('action is not a known value', Code.InvalidArgument)
  }
  return name
}

type AuditValues = MessageInitShape<typeof AuditEventSchema>['before']

export function auditEventToWire({
  event: e,
  household,
}: AuditEventListItem): MessageInitShape<typeof AuditEventSchema> {
  return {
    id: e.id,
    createdAt: timestampFromDate(e.createdAt),
    action: auditActionToWire(e.action),
    actorUserId: e.actorUserId ?? '',
    actorEmail: e.actorEmail ?? '',
    householdId: e.householdId ?? '',
    householdName: household?.name ?? '',
    targetType: e.targetType ?? '',
    targetId: e.targetId ?? '',
    before: (e.before ?? undefined) as AuditValues,
    after: (e.after ?? undefined) as AuditValues,
    ip: e.ip ?? '',
    userAgent: e.userAgent ?? '',
    requestId: e.requestId ?? '',
  }
}

export function workerRunEntryToWire({
  run,
  actor,
}: WorkerRunListItem): MessageInitShape<typeof WorkerRunEntrySchema> {
  return {
    id: run.id,
    workerId: run.workerId,
    run: workerRunToWire({
      ...run,
      durationMs: run.finishedAt.getTime() - run.startedAt.getTime(),
    }),
    actorEmail: actor?.email ?? '',
  }
}
