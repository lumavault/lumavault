import { getEpisodesForRefile } from '#/data/cinema/media-file/get-refile-media-file.js'
import type { RefileEpisodeRow } from '#/data/cinema/media-file/types.js'
import { moveMediaFilesToEpisodes } from '#/data/cinema/media-file/update-media-file.js'
import { log } from '#/lib/logger.js'
import type { ModuleContext } from '#/server/modules.js'
import type { AuditActor } from '#/services/audit/index.js'
import {
  episodeDisplayTitle,
  removeMediaFile,
} from '#/services/cinema-library/index.js'

import { planSeasonRefile, type SeasonEpisode } from './plan.js'

export interface RefileSummary {
  /** One line per moved file, such as Show S01E03 to E02. */
  moved: string[]
  /** One line per deleted second copy. */
  deleted: string[]
  /** One line per season left alone, with the reason. */
  skipped: string[]
}

function groupBySeason(rows: RefileEpisodeRow[]): RefileEpisodeRow[][] {
  const seasons = new Map<string, RefileEpisodeRow[]>()
  for (const row of rows) {
    const key = `${row.episode.seriesId}:${row.episode.seasonNumber}`
    seasons.set(key, [...(seasons.get(key) ?? []), row])
  }
  return [...seasons.values()]
}

/**
 * Moves each downloaded episode file that is named after another episode of its season to that
 * episode, and deletes it instead when that episode keeps a file of its own. Seasons with a
 * download in progress are left for a later run.
 */
export async function refileMisnamedEpisodes(
  ctx: Pick<ModuleContext, 'db' | 'gateway'>,
  actor: AuditActor,
): Promise<RefileSummary> {
  const summary: RefileSummary = { moved: [], deleted: [], skipped: [] }
  for (const rows of groupBySeason(await getEpisodesForRefile(ctx.db))) {
    const first = rows[0]!
    const label = (episode: SeasonEpisode) =>
      episodeDisplayTitle(
        first.series.title,
        first.episode.seasonNumber,
        episode.episodeNumber,
      )
    const seasonLabel = `${first.series.title} season ${first.episode.seasonNumber}`
    const plan = planSeasonRefile(
      rows.map((row) => ({
        id: row.episode.id,
        episodeNumber: row.episode.episodeNumber,
        title: row.episode.title,
        file: row.file && { ...row.file, fromJob: row.fromJob },
      })),
    )
    if (plan.unclear) {
      summary.skipped.push(`${seasonLabel}: its file names are unclear`)
      continue
    }
    if (plan.moves.length + plan.duplicates.length === 0) {
      continue
    }
    if (first.seasonBusy) {
      summary.skipped.push(`${seasonLabel}: a download is in progress`)
      continue
    }

    // One transaction checks that every file the plan read is still in place, keepers included,
    // moves the misfiled ones and unmatches the second copies. Nothing is deleted before it
    // commits.
    const moved = await ctx.db.transaction((tx) =>
      moveMediaFilesToEpisodes(tx, [
        ...plan.moves.map(({ from, to }) => ({
          mediaFileId: from.file!.id,
          fromEpisodeId: from.id,
          toEpisodeId: to.id,
        })),
        ...plan.duplicates.flatMap(({ from, to }) => [
          {
            mediaFileId: from.file!.id,
            fromEpisodeId: from.id,
            toEpisodeId: null,
          },
          {
            mediaFileId: to.file!.id,
            fromEpisodeId: to.id,
            toEpisodeId: to.id,
          },
        ]),
      ]),
    )
    if (!moved) {
      summary.skipped.push(`${seasonLabel}: its files changed during the run`)
      continue
    }
    for (const { from } of plan.duplicates) {
      if (await removeMediaFile(ctx, from.file!.id, actor)) {
        summary.deleted.push(`${label(from)} (${from.file!.filename})`)
      }
    }
    for (const { from, to } of plan.moves) {
      log().info(
        {
          media_file_id: from.file!.id,
          from_episode_id: from.id,
          to_episode_id: to.id,
        },
        'cinema media file moved to the episode its name gives',
      )
      summary.moved.push(
        `${label(from)} to E${String(to.episodeNumber).padStart(2, '0')}`,
      )
    }
  }
  return summary
}
