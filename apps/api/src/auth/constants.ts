import type { DescMethod } from '@bufbuild/protobuf'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

// Admin plugin roles on the user. "admin" is the Super-Admin flag; everyone else is "user".
export const SUPER_ADMIN_ROLE = 'admin'
export const DEFAULT_USER_ROLE = 'user'
export const USER_ROLES = [SUPER_ADMIN_ROLE, DEFAULT_USER_ROLE] as const
export type UserRole = (typeof USER_ROLES)[number]

// Household roles, stored on Better Auth organization members. Each household has exactly one
// owner, who created it or was handed it, and who has every admin power.
export const HOUSEHOLD_OWNER_ROLE = 'owner'
export const HOUSEHOLD_ADMIN_ROLE = 'admin'
export const HOUSEHOLD_MEMBER_ROLE = 'member'
export const HOUSEHOLD_ROLES = [
  HOUSEHOLD_OWNER_ROLE,
  HOUSEHOLD_ADMIN_ROLE,
  HOUSEHOLD_MEMBER_ROLE,
] as const
export type HouseholdRole = (typeof HOUSEHOLD_ROLES)[number]

// Better Auth stores email and password sign-in as an account with this provider ID.
export const CREDENTIAL_PROVIDER_ID = 'credential'

// Household organizations get a random slug with this prefix. Slugs are never shown.
export const HOUSEHOLD_SLUG_PREFIX = 'household-'

export const PASSKEY_RP_NAME = 'LumaVault'

// Storage tickets: the format is fixed by the storage tickets scoping doc and checked against
// sdk/testdata/ticket-vectors.json, which the Go Gateway also passes.
export const TICKET_PREFIX = 'v1.'
export const UPLOAD_TICKET_TTL_SECONDS = 24 * 60 * 60
export const READ_TICKET_TTL_SECONDS = 6 * 60 * 60
export const TICKET_CLOCK_SKEW_SECONDS = 30
// Play now relay tickets use the same format under their own secret and are checked against
// sdk/testdata/relay-ticket-vectors.json, which the downloader's relay also passes.
export const RELAY_TICKET_TTL_SECONDS = 6 * 60 * 60

// API keys for background tools. A key is the prefix, 16 hex characters of short id, an
// underscore, and a random secret. It is sent in the header below, never as a cookie or bearer.
export const API_KEY_HEADER = 'x-api-key'
export const API_KEY_PREFIX = 'lvk_'
export const API_KEY_SHORT_ID_BYTES = 8
// A busy key writes its last-used time at most this often.
export const API_KEY_LAST_USED_THROTTLE_MS = 60 * 1000
export const API_KEY_NAME_MAX_LENGTH = 50
export const API_KEY_DESCRIPTION_MAX_LENGTH = 500

// Every RPC services/downloader calls. A downloader key is refused everywhere else.
export const DOWNLOADER_KEY_RPCS: readonly DescMethod[] = [
  CinemaSourcesService.method.claimDownloadJob,
  CinemaSourcesService.method.reportRaceWinner,
  CinemaSourcesService.method.reportDownloadProgress,
  CinemaSourcesService.method.startServingDownload,
  CinemaSourcesService.method.prepareDownloadUpload,
  CinemaSourcesService.method.finishDownloadJob,
  CinemaSourcesService.method.failDownloadJob,
  CinemaSourcesService.method.waitForStorage,
  CinemaSourcesService.method.releaseDownloadJob,
  IamService.method.prepareUpload,
  IamService.method.cancelUpload,
  CinemaService.method.addSubtitleTrack,
]
