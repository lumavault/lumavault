import type { ArtSlotRetry } from '#/data/cinema/art.js'
import type { cinemaPeople } from '#/db/schemas/cinema/discovery.js'

/** A person row in cinema.people, one per TMDB person, shared by every title that credits them. */
export type PersonRow = typeof cinemaPeople.$inferSelect

/** A person as cast and crew lists show them. photoObjectId is null while no photo is stored. */
export interface PersonSummary {
  id: string
  name: string
  photoObjectId: string | null
}

/** A person whose stored photo needs copying, replacing, or clearing. */
export interface PersonPhotoTarget {
  id: string
  createdAt: Date
  photoPath: string | null
  photoSyncedPath: string | null
  photoObjectId: string | null
  photoClaimActive: boolean
  photoRetry: ArtSlotRetry
}

/** Result of updating a person's stored photo. */
export interface UpdatePersonPhotoResult {
  person: PersonRow
  applied: boolean
  replacedObjectIds: string[]
}
