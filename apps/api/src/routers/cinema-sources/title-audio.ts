// Reads and changes a title's audio languages. The main audio language belongs to the movie or
// whole show and is shared by every viewer.
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { listStoredAudioTracks } from '#/data/cinema/audio/get-audio-tracks.js'
import type { AudioTrackRow } from '#/data/cinema/audio/types.js'
import { createDownloadJobEvents } from '#/data/cinema/download-job-event/create-download-job-event.js'
import {
  getQueuedTitleDownloadJobsForUpdate,
  getRequestedTitleDownloadJobs,
} from '#/data/cinema/download-job/get-download-job.js'
import type {
  DownloadTarget,
  RequestedTitleJob,
} from '#/data/cinema/download-job/types.js'
import { cancelDownloadJob } from '#/data/cinema/download-job/update-download-job-status.js'
import { setQueuedDownloadJobAudio } from '#/data/cinema/download-job/update-download-job.js'
import { getMovieLanguagesByTmdbIds } from '#/data/cinema/movie/get-movie.js'
import { getRemainingRequests } from '#/data/cinema/request/get-request.js'
import { getSeriesLanguagesByTmdbIds } from '#/data/cinema/series/get-series.js'
import {
  audioTitleOf,
  tmdbIdsByKind,
} from '#/data/cinema/title-audio/audio-title.js'
import { getTitleAudios } from '#/data/cinema/title-audio/get-title-audio.js'
import type { AudioTitle } from '#/data/cinema/title-audio/types.js'
import { upsertTitleAudio } from '#/data/cinema/title-audio/upsert-title-audio.js'
import type { DbOrTx } from '#/db/index.js'
import { log } from '#/lib/logger.js'
import { TmdbError, type TmdbClient } from '#/lib/tmdb/index.js'
import { requireCinemaAccess } from '#/routers/cinema/convert.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import { resolveTmdb } from '#/services/cinema-library/index.js'

import { ORIGINAL_LANGUAGE_LOOKUPS_AT_ONCE } from './constants.js'
import { titleAudioFromWire, type TitleAudioInfo } from './convert.js'
import { storedLanguages } from './replacement-audio.js'
import { targetKey } from './request-plan.js'

function titleKey(title: AudioTitle): string {
  return `${title.kind}:${title.tmdbId}`
}

// The original language TMDB gives a title, or null when TMDB does not know it or fails, so a
// status still answers while TMDB is down. The client remembers answers for a day.
async function lookUpOriginalLanguage(
  tmdb: TmdbClient,
  title: AudioTitle,
): Promise<string | null> {
  try {
    return title.kind === 'movie'
      ? await tmdb.getMovieOriginalLanguage(title.tmdbId)
      : await tmdb.getSeriesOriginalLanguage(title.tmdbId)
  } catch (err) {
    // Without a TMDB key there is nothing to look up, and every status would log it.
    if (!(err instanceof TmdbError && err.reason === 'not_configured')) {
      log().error({ err }, 'failed to look up original language on TMDB')
    }
    return null
  }
}

// Original languages by title key. The library's own come first; TMDB is asked only for the rest,
// once per title however many of its episodes are read.
async function loadOriginalLanguages(
  ctx: ModuleContext,
  titles: AudioTitle[],
): Promise<Map<string, string | null>> {
  const { movieIds, seriesIds } = tmdbIdsByKind(titles)
  const [movies, series] = await Promise.all([
    getMovieLanguagesByTmdbIds(ctx.db, movieIds),
    getSeriesLanguagesByTmdbIds(ctx.db, seriesIds),
  ])
  const languages = new Map<string, string | null>()
  const unknown: AudioTitle[] = []
  for (const title of titles) {
    const stored = (title.kind === 'movie' ? movies : series).get(title.tmdbId)
    if (stored) {
      languages.set(titleKey(title), stored)
    } else {
      unknown.push(title)
    }
  }
  const tmdb = resolveTmdb(ctx)
  for (let i = 0; i < unknown.length; i += ORIGINAL_LANGUAGE_LOOKUPS_AT_ONCE) {
    await Promise.all(
      unknown
        .slice(i, i + ORIGINAL_LANGUAGE_LOOKUPS_AT_ONCE)
        .map(async (title) => {
          languages.set(
            titleKey(title),
            await lookUpOriginalLanguage(tmdb, title),
          )
        }),
    )
  }
  return languages
}

/** The audio languages of each given movie or episode, by target key. */
export async function loadTitleAudio(
  ctx: ModuleContext,
  targets: DownloadTarget[],
): Promise<Map<string, TitleAudioInfo>> {
  const titles = [
    ...new Map(
      targets.map(audioTitleOf).map((title) => [titleKey(title), title]),
    ).values(),
  ]
  const [originals, saved, stored] = await Promise.all([
    loadOriginalLanguages(ctx, titles),
    getTitleAudios(ctx.db, titles),
    listStoredAudioTracks(ctx.db, targets),
  ])
  const mains = new Map(saved.map((row) => [titleKey(row), row.language]))
  const tracks = new Map<string, AudioTrackRow[]>()
  for (const { target, track } of stored) {
    const key = targetKey(target)
    tracks.set(key, [...(tracks.get(key) ?? []), track])
  }
  return new Map(
    targets.map((target) => {
      const title = titleKey(audioTitleOf(target))
      const original = originals.get(title) ?? null
      const main = mains.get(title) ?? null
      const key = targetKey(target)
      return [
        key,
        {
          original,
          main,
          stored: storedLanguages(tracks.get(key) ?? [], [main, original]),
        },
      ]
    }),
  )
}

// Whether a queued job was asked for in the language, so changing to it leaves the job alone.
function isQueuedIn(
  job: Pick<RequestedTitleJob, 'originalLanguage' | 'requestedAudioLanguage'>,
  language: string,
): boolean {
  return (job.requestedAudioLanguage ?? job.originalLanguage) === language
}

/** How many requested downloads switch to a new main audio, and how many finish without it. */
async function countAffectedDownloads(
  db: DbOrTx,
  title: AudioTitle,
  language: string,
): Promise<{ waitingDownloads: number; runningDownloads: number }> {
  const jobs = await getRequestedTitleDownloadJobs(db, title)
  return {
    waitingDownloads: jobs.filter(
      (job) => job.status === 'queued' && !isQueuedIn(job, language),
    ).length,
    // A running job may have fallen back, so what counts is the language it downloads in.
    runningDownloads: jobs.filter(
      (job) =>
        job.status === 'downloading' &&
        (job.audioLanguage ?? job.originalLanguage) !== language,
    ).length,
  }
}

/**
 * Moves a title's queued jobs to its new main audio language. Requests are ranked again for it,
 * and so is an upgrade a viewer joined, since its stored file may be gone. Other upgrades and
 * re-downloads for a missing language are cancelled, since the upgrade worker searches their
 * files again for the new language. Other re-downloads keep their releases, and the
 * downloader checks those for the new language. Running jobs finish as they are.
 */
export async function switchQueuedJobs(
  tx: DbOrTx,
  title: AudioTitle,
  language: string,
  userId: string,
): Promise<void> {
  for (const job of await getQueuedTitleDownloadJobsForUpdate(tx, title)) {
    if (isQueuedIn(job, language)) {
      continue
    }
    const cancel =
      job.kind === 'upgrade'
        ? (await getRemainingRequests(tx, job.id)).priority === null
        : job.redownloadReason === 'missing_audio'
    if (cancel) {
      await cancelDownloadJob(tx, job.id)
      await createDownloadJobEvents(tx, [
        {
          jobId: job.id,
          kind: 'cancelled',
          details: { bySuperAdmin: false },
          userId,
        },
      ])
    } else {
      await setQueuedDownloadJobAudio(tx, job.id, language, {
        rankAgain: job.kind !== 'redownload',
      })
    }
  }
}

export const module: ApiModule = {
  name: 'cinema-sources-title-audio',
  rpc(router, ctx) {
    router.rpc(CinemaSourcesService.method.setTitleAudio, async (req, call) => {
      const { viewer } = await requireCinemaAccess(call, ctx)
      const { title, language } = titleAudioFromWire(req)
      await ctx.db.transaction(async (tx) => {
        await upsertTitleAudio(tx, title, language)
        await switchQueuedJobs(tx, title, language, viewer.userId)
      })
      return {}
    })

    router.rpc(
      CinemaSourcesService.method.checkTitleAudioChange,
      async (req, call) => {
        await requireCinemaAccess(call, ctx)
        const { title, language } = titleAudioFromWire(req)
        return countAffectedDownloads(ctx.db, title, language)
      },
    )
  },
}
