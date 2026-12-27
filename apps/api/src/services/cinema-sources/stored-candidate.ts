import type { SourceRow } from '#/data/cinema/source/types.js'
import type { StoredCandidate } from '#/db/schemas/cinema/requests.js'
import type { AddonCandidate } from '#/lib/addons/index.js'

import { RESOLUTION_HEIGHTS } from './constants.js'

/** The stored form of a ranked candidate, as a job keeps it. */
export function toStoredCandidate(
  source: SourceRow,
  candidate: AddonCandidate,
): StoredCandidate {
  const base = {
    sourceId: source.id,
    sourceName: source.name,
    streamTitle: candidate.label,
    resolutionHeight: candidate.resolution
      ? RESOLUTION_HEIGHTS[candidate.resolution]
      : undefined,
    sizeBytes: candidate.sizeBytes ?? undefined,
    seeders: candidate.seeders ?? undefined,
    packScope: candidate.packScope ?? undefined,
    releaseType: candidate.releaseType ?? undefined,
    releaseGroup: candidate.releaseGroup ?? undefined,
    bingeGroup: candidate.bingeGroup ?? undefined,
  }
  const link = candidate.source
  if (link.kind === 'url') {
    return { ...base, transport: 'https', httpsUrl: link.url }
  }
  return {
    ...base,
    transport: 'bittorrent',
    infoHash: link.infoHash,
    fileIndex: link.fileIndex ?? undefined,
    trackers: link.trackers,
  }
}
