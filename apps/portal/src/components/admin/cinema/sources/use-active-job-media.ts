// Enriches active download jobs with event metadata and cached TMDB poster artwork.
import * as React from 'react'
import { createQueryOptions } from '@connectrpc/connect-query'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  type DownloadJob,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { useTransport } from '@lumavault/ui/rpc'
import { useQueries } from '@tanstack/react-query'
import {
  catalogLookupForJob,
  compareJobsByPriorityAge,
  EMPTY_ENRICHMENT,
  isDownloadingJob,
  isQueuedJob,
  summarizeJobEvents,
  type CatalogLookup,
  type EnrichedJob,
  type JobArtwork,
} from '#/components/admin/cinema/sources/download-queue-model'

const ACTIVE_EVENTS_STALE_MS = 4000
// Each detailed job polls its own events, so only the jobs nearest the front get them.
const MAX_ENRICHED_ACTIVE_JOBS = 25
// One catalog search per title, so a long queue of different movies does not flood the catalog.
const MAX_ARTWORK_LOOKUPS = 40

export interface ActiveJobMedia {
  downloading: EnrichedJob[]
  queued: EnrichedJob[]
  byJobId: Map<string, EnrichedJob>
}

export function useActiveJobMedia(jobs: DownloadJob[]): ActiveJobMedia {
  const transport = useTransport()

  // Running jobs first, then the queue from its front, so the jobs that run next get details.
  const activeJobs = React.useMemo(
    () => [
      ...jobs.filter(isDownloadingJob),
      ...jobs.filter(isQueuedJob).sort(compareJobsByPriorityAge),
    ],
    [jobs],
  )
  const detailedJobs = React.useMemo(
    () => activeJobs.slice(0, MAX_ENRICHED_ACTIVE_JOBS),
    [activeJobs],
  )

  const lookups = React.useMemo(() => {
    const unique = new Map<string, CatalogLookup>()
    for (const job of activeJobs) {
      const lookup = catalogLookupForJob(job)
      if (lookup && !unique.has(lookup.key)) {
        unique.set(lookup.key, lookup)
      }
    }
    return [...unique.values()].slice(0, MAX_ARTWORK_LOOKUPS)
  }, [activeJobs])

  const eventQueries = useQueries({
    queries: detailedJobs.map((job) => ({
      ...createQueryOptions(
        CinemaSourcesService.method.getDownloadJobEvents,
        { jobId: job.id },
        { transport },
      ),
      staleTime: ACTIVE_EVENTS_STALE_MS,
      retry: false,
    })),
  })

  const artworkQueries = useQueries({
    queries: lookups.map((lookup) => ({
      ...createQueryOptions(
        CinemaService.method.searchCatalog,
        { query: lookup.query, kind: lookup.kind },
        { transport },
      ),
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: 30 * 60 * 1000,
      retry: false,
    })),
  })

  return React.useMemo(() => {
    const artworkByKey = new Map<string, JobArtwork>()
    lookups.forEach((lookup, index) => {
      const results = artworkQueries[index]?.data?.results
      if (!results) return
      const match =
        results.find((result) => result.tmdbId === lookup.tmdbId) ?? results[0]
      if (!match) return
      artworkByKey.set(lookup.key, {
        posterUrl: match.posterUrl,
        backdropUrl: match.backdropUrl,
        releaseYear: match.releaseYear || undefined,
      })
    })

    const byJobId = new Map<string, EnrichedJob>()
    const downloading: EnrichedJob[] = []
    const queued: EnrichedJob[] = []

    activeJobs.forEach((job, index) => {
      const events = eventQueries[index]?.data?.events
      const enrichment = events ? summarizeJobEvents(events) : EMPTY_ENRICHMENT
      const lookup = catalogLookupForJob(job)
      const artwork = lookup ? (artworkByKey.get(lookup.key) ?? null) : null
      const entry: EnrichedJob = { job, enrichment, artwork }
      byJobId.set(job.id, entry)
      if (isDownloadingJob(job)) {
        downloading.push(entry)
      } else if (isQueuedJob(job)) {
        queued.push(entry)
      }
    })

    return { downloading, queued, byJobId }
  }, [activeJobs, lookups, eventQueries, artworkQueries])
}
