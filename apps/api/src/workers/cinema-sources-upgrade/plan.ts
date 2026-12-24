// Decides which stored files a pass searches, and what for.
import type { AudioTrackRow } from '#/data/cinema/audio/types.js'
import type {
  QualityPresetValue,
  UpgradableMediaFile,
} from '#/data/cinema/media-file/types.js'
import { isHigherPreset, type LadderPreset } from '#/lib/addons/index.js'
import {
  keptSecond,
  missingAudio,
  wantedAudio,
} from '#/routers/cinema-sources/replacement-audio.js'

/** A stored file to search a better copy of. */
export interface PlannedFile {
  file: UpgradableMediaFile
  /** The wanted language it lacks, or null when it lacks none worth searching for. */
  missing: 'main' | 'second' | null
  /** Whether a release at a higher preset is worth taking. */
  upgradable: boolean
  /** The second language such a release may not lose, or null when there is none. */
  keptSecond: string | null
}

export interface PlanOptions {
  upgradePreset: QualityPresetValue
  addedAfter: Date
  audioAfter: Date
  /** False while enough language re-downloads are active, which leaves out files lacking one. */
  searchAudio: boolean
}

/**
 * The files to search, in the order given, except that ones lacking a language because their
 * title's setting changed go first.
 */
export function planFiles(
  files: UpgradableMediaFile[],
  tracks: Map<string, AudioTrackRow[]>,
  options: PlanOptions,
): PlannedFile[] {
  const planned = files
    .map((file): PlannedFile => {
      const { mainAudio, addedAt } = file
      const inAudioWindow =
        addedAt > options.audioAfter ||
        (mainAudio !== null && mainAudio.setAt > options.audioAfter)
      const wanted = wantedAudio(
        mainAudio?.language ?? null,
        file.originalLanguage,
      )
      const stored = tracks.get(file.mediaFileId) ?? []
      return {
        file,
        missing: inAudioWindow
          ? missingAudio(wanted, stored, file.target.kind === 'episode')
          : null,
        keptSecond: keptSecond(wanted, stored),
        upgradable:
          addedAt > options.addedAfter &&
          climbs(options.upgradePreset, file.matchedPreset),
      }
    })
    .filter((p) => (p.missing ? options.searchAudio : p.upgradable))
  const goesFirst = (p: PlannedFile) =>
    p.missing !== null && setSinceChecked(p.file)
  return [...planned.filter(goesFirst), ...planned.filter((p) => !goesFirst(p))]
}

// True when the title's language was set after the file was stored and last searched.
function setSinceChecked(file: UpgradableMediaFile): boolean {
  const setAt = file.mainAudio?.setAt
  return (
    setAt !== undefined &&
    file.addedAt < setAt &&
    (file.upgradeCheckedAt === null || file.upgradeCheckedAt < setAt)
  )
}

/** Only climbing presets is an upgrade. A stored Play now copy is below every ladder preset. */
export function climbs(
  candidate: LadderPreset | QualityPresetValue | null,
  stored: QualityPresetValue,
): boolean {
  if (candidate === null || candidate === 'play_now') {
    return false
  }
  return stored === 'play_now' || isHigherPreset(candidate, stored)
}
