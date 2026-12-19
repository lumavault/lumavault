import { log } from '#/lib/logger.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'

import { ART_SYNC_BATCH_SIZE, ART_SYNC_INTERVAL_MS } from './constants.js'
import {
  copyPendingCinemaArt,
  type ArtSweepOptions,
  type ArtSweepSummary,
} from './sweep.js'

export {
  ALLOWED_ART_MIME_TYPES,
  ART_EXTENSION_MIME_TYPES,
  ART_FETCH_TIMEOUT_MS,
  ART_MIME_DEFAULT_EXTENSIONS,
  ART_SYNC_BATCH_SIZE,
  ART_SYNC_INTERVAL_MS,
  DEFAULT_TMDB_IMAGE_BASE_URL,
  MAX_ART_IMAGE_BYTES,
  TMDB_ART_FALLBACK_SIZES,
  TMDB_ART_SIZES,
  TMDB_BACKDROP_FALLBACK_SIZE,
  TMDB_BACKDROP_SIZE,
  TMDB_POSTER_FALLBACK_SIZE,
  TMDB_PHOTO_SIZE,
  TMDB_POSTER_SIZE,
  TMDB_STILL_FALLBACK_SIZE,
  TMDB_STILL_SIZE,
} from './constants.js'
export {
  ArtFetchError,
  buildTmdbImageUrl,
  fetchTmdbImage,
  fetchTmdbImageAtSize,
  type ArtFetchErrorReason,
  type ArtKind,
  type FetchedArtImage,
  type FetchTmdbImageOptions,
} from './fetch.js'
export {
  copyPendingCinemaArt,
  type ArtSweepOptions,
  type ArtSweepSummary,
} from './sweep.js'

export interface CinemaArtWorker {
  start(): void
  /** Runs one art sync pass immediately and resolves when it finishes. */
  runOnce(): Promise<ArtSweepSummary>
  /** Stops scheduling sweeps and waits for any in-flight pass to finish. */
  stop(): Promise<void>
}

export interface CinemaArtWorkerOptions extends Omit<
  ArtSweepOptions,
  'shouldStop'
> {
  intervalMs?: number
  /** What each timer tick runs instead of runOnce, so the registry can save scheduled runs. */
  scheduledRun?: () => Promise<unknown>
}

/** Creates a periodic Cinema art worker that copies TMDB art into LumaVault and stops cleanly. */
export function createCinemaArtWorker(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  options: CinemaArtWorkerOptions = {},
): CinemaArtWorker {
  const intervalMs = options.intervalMs ?? ART_SYNC_INTERVAL_MS
  const batchSize = options.batchSize ?? ART_SYNC_BATCH_SIZE
  const onError =
    options.onError ??
    ((err: unknown) => log().error({ err }, 'cinema art sweep failed'))

  let timer: NodeJS.Timeout | undefined
  let started = false
  let stopped = false
  let inFlight: Promise<ArtSweepSummary> | null = null

  function runOnce(): Promise<ArtSweepSummary> {
    if (inFlight) {
      return inFlight
    }
    const sweep = copyPendingCinemaArt(ctx, {
      ...options,
      batchSize,
      shouldStop: () => stopped,
      onError,
    })
      .catch((err): ArtSweepSummary => {
        onError(err)
        return {
          copied: 0,
          replaced: 0,
          cleared: 0,
          failed: 1,
          gaveUp: 0,
          stoppedByRateLimit: false,
        }
      })
      .finally(() => {
        if (inFlight === sweep) {
          inFlight = null
        }
      })
    inFlight = sweep
    return sweep
  }

  function scheduleLoop(): void {
    if (stopped) {
      return
    }
    void (options.scheduledRun ?? runOnce)().finally(() => {
      if (stopped) {
        return
      }
      timer = setTimeout(scheduleLoop, intervalMs)
      timer.unref()
    })
  }

  return {
    start() {
      if (started) {
        return
      }
      started = true
      stopped = false
      scheduleLoop()
    },
    runOnce,
    async stop() {
      started = false
      stopped = true
      clearTimeout(timer)
      timer = undefined
      if (inFlight) {
        await inFlight
      }
    },
  }
}

export const CINEMA_ART_WORKER_ID = 'cinema-art'

let worker: CinemaArtWorker | undefined

function formatArtSummary(summary: ArtSweepSummary): string {
  const parts: string[] = []
  if (summary.copied > 0) parts.push(`copied ${summary.copied}`)
  if (summary.replaced > 0) parts.push(`replaced ${summary.replaced}`)
  if (summary.cleared > 0) parts.push(`cleared ${summary.cleared}`)
  if (summary.failed > 0) parts.push(`failed ${summary.failed}`)
  if (summary.gaveUp > 0) parts.push(`gave up on ${summary.gaveUp}`)
  if (parts.length === 0) {
    return summary.stoppedByRateLimit
      ? 'Stopped on TMDB rate limit'
      : 'No artwork changes needed'
  }
  const text = parts.join(', ')
  const titled = text.charAt(0).toUpperCase() + text.slice(1)
  return summary.stoppedByRateLimit
    ? `${titled} (rate-limited by TMDB)`
    : titled
}

// Only this entrypoint exports module so loadModules registers the worker once.
export const module: ApiModule = {
  name: 'cinema-art',
  start(ctx) {
    worker = createCinemaArtWorker(ctx, {
      scheduledRun: () => ctx.workers.runScheduled(ctx, CINEMA_ART_WORKER_ID),
    })
    worker.start()
  },
  async stop() {
    await worker?.stop()
    worker = undefined
  },
  workers: [
    {
      id: CINEMA_ART_WORKER_ID,
      name: 'Cinema art sync',
      description:
        'Downloads pending TMDB posters, backdrops, episode stills, and people photos into LumaVault storage.',
      schedule: 'Every 30 seconds',
      async run(ctx) {
        const summary = worker
          ? await worker.runOnce()
          : await copyPendingCinemaArt(ctx)
        return formatArtSummary(summary)
      },
    },
  ],
}
