import type { IamApp } from '#/iam/constants.js'
import type { DiskUsage } from '#/lib/storage-gateway.js'

/** Who pays for an upload. */
export type Billing =
  | { kind: 'household'; householdId: string }
  /** The instance-wide Cinema or Arcade library. Super-Admin only; billed to no one. */
  | { kind: 'shared' }

export interface ReserveInput {
  userId: string
  app: IamApp
  sizeBytes: bigint
  billing: Billing
}

export interface Reservation {
  reservationId: string
  householdId: string | null
  expiresAt: Date
}

export interface FinishInput {
  userId: string
  reservationId: string
  objectId: string
}

export interface FinishedUpload {
  objectId: string
  householdId: string | null
  bytes: bigint
}

export interface StoreServerObjectInput {
  app: IamApp
  bytes: Uint8Array
  filename: string
  mimeType: string
}

export interface StoredServerObject {
  objectId: string
  bytes: bigint
  sha256Digest: string
  mimeType: string
  filename: string
}

export interface ServerObjectClaim {
  app: IamApp
  objectId: string
  bytes: bigint
}

/** How full a shared library is. usedBytes is the sum of the three in-use parts. */
export interface LibraryStorage {
  /** Null when no cap is set. */
  capBytes: bigint | null
  /** Every unreleased shared object: videos, subtitles, and art. */
  storedBytes: bigint
  /** Pending shared upload reservations. */
  handUploadsInFlightBytes: bigint
  /** Expected size of downloads with no stored file yet, as the app's hook reports it. */
  downloadsInFlightBytes: bigint
  usedBytes: bigint
}

/** One household's share of the instance pool. */
export interface HouseholdStorage {
  householdId: string
  name: string
  capBytes: bigint
  usedBytes: bigint
  reservedBytes: bigint
}

/** The Gateway's disk with the highest instance limit it allows today. */
export interface InstanceDisk extends DiskUsage {
  ceilingBytes: bigint
  /** Null when no instance limit is set. */
  holdsLimit: boolean | null
}

/** The instance storage picture: the limit, the disk, and every slice of the pool. */
export interface InstanceStorage {
  /** Null until the Super-Admin sets a limit. */
  limitBytes: bigint | null
  poolUsedBytes: bigint
  /** Never below zero. Null when no limit is set. */
  poolRemainingBytes: bigint | null
  /** Null when the Gateway cannot be reached. */
  disk: InstanceDisk | null
  households: HouseholdStorage[]
  sharedLibraries: (LibraryStorage & { app: IamApp })[]
}
