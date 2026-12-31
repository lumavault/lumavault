import type { DownloadTarget } from '#/data/cinema/download-job/types.js'

/** An episode by its series' TMDB ID and its season and episode numbers. */
export type EpisodeTarget = Extract<DownloadTarget, { kind: 'episode' }>
