// Reads and changes a title's audio languages. The main audio language belongs to the movie or
// whole show and is shared by every viewer.
import { CinemaSourcesService } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { listStoredAudioTracks } from '#/data/cinema/audio/get-audio-tracks.js'
import type { AudioTrackRow } from '#/data/cinema/audio/types.js'
import type { DownloadTarget } from '#/data/cinema/download-job/types.js'
import { audioTitleOf } from '#/data/cinema/title-audio/audio-title.js'
import { getStoredOriginalLanguages } from '#/data/cinema/title-audio/get-original-language.js'
import { getTitleAudios } from '#/data/cinema/title-audio/get-title-audio.js'
import type { AudioTitle } from '#/data/cinema/title-audio/types.js'
import { upsertTitleAudio } from '#/data/cinema/title-audio/upsert-title-audio.js'
import { requireCinemaAccess } from '#/routers/cinema/convert.js'
import type { ApiModule, ModuleContext } from '#/server/modules.js'
import { lookUpOriginalLanguage } from '#/services/cinema-library/index.js'

import { titleAudioFromWire, type TitleAudioInfo } from './convert.js'
import { storedLanguages } from './replacement-audio.js'
import { targetKey } from './request-plan.js'

function titleKey(title: AudioTitle): string {
  return `${title.kind}:${title.tmdbId}`
}

// Original languages by title key. The library's own come first; TMDB is asked only for the rest,
// once per title however many of its episodes are read.
async function loadOriginalLanguages(
  ctx: ModuleContext,
  titles: AudioTitle[],
): Promise<Map<string, string | null>> {
  const stored = await getStoredOriginalLanguages(ctx.db, titles)
  const languages = new Map(
    stored.map((title) => [titleKey(title), title.language]),
  )
  await Promise.all(
    titles
      .filter((title) => !languages.has(titleKey(title)))
      .map(async (title) => {
        languages.set(titleKey(title), await lookUpOriginalLanguage(ctx, title))
      }),
  )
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

export const module: ApiModule = {
  name: 'cinema-sources-title-audio',
  rpc(router, ctx) {
    router.rpc(CinemaSourcesService.method.setTitleAudio, async (req, call) => {
      await requireCinemaAccess(call, ctx)
      const { title, language } = titleAudioFromWire(req)
      await upsertTitleAudio(ctx.db, title, language)
      return {}
    })
  },
}
