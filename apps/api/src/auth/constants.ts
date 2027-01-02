import type { DescMethod } from '@bufbuild/protobuf'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { IamService } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'

import type { Permissions } from './roles.js'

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
// An offline download's HLS master, and every playlist and read ticket under it, lasts this long.
export const DOWNLOAD_PLAYLIST_TTL_SECONDS = 7 * 24 * 60 * 60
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

// The permission each RPC needs from a caller that has an access-control role. A caller with a
// role is refused any RPC missing here. Callers without one, today sessions and Super-Admin keys,
// are judged by the RPC's own guards.
export const RPC_PERMISSIONS: readonly (readonly [DescMethod, Permissions])[] =
  [
    [CinemaSourcesService.method.claimDownloadJob, { downloadJob: ['claim'] }],
    [CinemaSourcesService.method.reportRaceWinner, { downloadJob: ['report'] }],
    [
      CinemaSourcesService.method.reportDownloadProgress,
      { downloadJob: ['report'] },
    ],
    [
      CinemaSourcesService.method.startServingDownload,
      { downloadJob: ['report'] },
    ],
    [CinemaSourcesService.method.waitForStorage, { downloadJob: ['report'] }],
    [
      CinemaSourcesService.method.prepareDownloadUpload,
      { downloadJob: ['upload'] },
    ],
    [
      CinemaSourcesService.method.finishDownloadJob,
      { downloadJob: ['finish'] },
    ],
    [CinemaSourcesService.method.failDownloadJob, { downloadJob: ['fail'] }],
    [CinemaSourcesService.method.planCopies, { downloadJob: ['report'] }],
    [CinemaSourcesService.method.addCopy, { downloadJob: ['finish'] }],
    [CinemaSourcesService.method.skipCopy, { downloadJob: ['fail'] }],
    [
      CinemaSourcesService.method.claimStereoFallback,
      { downloadJob: ['claim'] },
    ],
    [
      CinemaSourcesService.method.prepareStereoFallbackUpload,
      { downloadJob: ['upload'] },
    ],
    [
      CinemaSourcesService.method.addStereoFallback,
      { downloadJob: ['finish'] },
    ],
    [CinemaSourcesService.method.skipStereoFallback, { downloadJob: ['fail'] }],
    [
      CinemaSourcesService.method.releaseDownloadJob,
      { downloadJob: ['release'] },
    ],
    [IamService.method.prepareUpload, { sharedLibraryUpload: ['prepare'] }],
    [IamService.method.cancelUpload, { sharedLibraryUpload: ['cancel'] }],
    [CinemaService.method.addSubtitleTrack, { subtitleTrack: ['create'] }],
  ]
