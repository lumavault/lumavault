import { create } from '@bufbuild/protobuf'
import {
  SubtitleTrackSchema,
  type AudioTrack,
  type SubtitleTrack,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  isForcedTextTrack,
  type StartingTracks,
  type TrackWish,
} from '#/receiver/messages'

import type { CastMediaInfo, CastMediaSession, CastSender } from './cast-sender'
import {
  activePreference,
  loadSubtitlePreference,
  resolveRegularTrack,
  saveSubtitlePreference,
  withPick,
} from './subtitle-prefs'
import {
  baseLanguage,
  canonicalLanguage,
  formatAudioTrackLabel,
} from './track-labels'
import {
  isForeignAudio,
  preferredAudioLanguage,
  writeTitleAudioLanguage,
  type SelectableAudioTrack,
} from './use-audio-tracks'

// One audio or subtitle track as the TV lists it.
export interface TvTrack {
  // The TV's own number for the track, which a new load of the same title may change.
  id: number
  // The name and language tag the playlist gives the track.
  name: string
  language: string
  // A subtitle track that only translates foreign lines.
  forced: boolean
}

// The audio and subtitle tracks the TV found in the title it plays, and which are on. The TV
// may list fewer audio tracks than the playlist has: it leaves out tracks whose channel count
// differs from the one it plays.
export interface TvTracks {
  audio: TvTrack[]
  text: TvTrack[]
  activeIds: number[]
}

export const NO_TV_TRACKS: TvTracks = { audio: [], text: [], activeIds: [] }

// Reads the tracks out of what the TV reports. Returns the previous object when nothing
// changed, so a report that only moves the position redraws no menu.
export function readTvTracks(
  info: CastMediaInfo,
  live: CastMediaSession | null,
  previous: TvTracks,
): TvTracks {
  const listed = (type: string, text: boolean): TvTrack[] =>
    (info.tracks ?? [])
      .filter((track) => String(track.type) === type)
      .map((track) => ({
        id: track.trackId,
        name: track.name ?? '',
        language: track.language ?? '',
        // Google's sender types leave out the roles the receiver reports.
        forced:
          text &&
          isForcedTextTrack(track as { name?: string; roles?: string[] }),
      }))
  const next: TvTracks = {
    audio: listed('AUDIO', false),
    text: listed('TEXT', true),
    activeIds: [...(live?.activeTrackIds ?? [])],
  }
  return JSON.stringify(next) === JSON.stringify(previous) ? previous : next
}

function activeOf(tracks: TvTracks, list: TvTrack[]): TvTrack | undefined {
  return list.find((track) => tracks.activeIds.includes(track.id))
}

// The TV's audio tracks for the audio menu, each under its number on the TV. The playlist names
// a track the way the browser's menu labels it, so the name is the label.
export function tvAudioTracks(tracks: TvTracks): SelectableAudioTrack[] {
  return tracks.audio.map((track, position) => ({
    index: track.id,
    language: track.language,
    label:
      track.name.trim() ||
      formatAudioTrackLabel({ language: track.language }, position),
    isDefault: false,
  }))
}

// The number of the audio track playing on the TV, or -1 when the TV names none.
export function activeTvAudioIndex(tracks: TvTracks): number {
  return activeOf(tracks, tracks.audio)?.id ?? -1
}

// The TV's subtitle tracks for the subtitle menu, each under its number on the TV.
export function tvSubtitleTracks(tracks: TvTracks): SubtitleTrack[] {
  return tracks.text.map((track) =>
    create(SubtitleTrackSchema, {
      id: String(track.id),
      language: track.language,
      label: track.name.trim() || track.language || 'Unknown',
      isForced: track.forced,
    }),
  )
}

export function activeTvSubtitleId(tracks: TvTracks): string | null {
  const active = activeOf(tracks, tracks.text)
  return active ? String(active.id) : null
}

// The TV's active tracks with one kind's choice replaced. Null turns that kind off.
function activeIdsWith(
  tracks: TvTracks,
  kind: TvTrack[],
  id: number | null,
): number[] {
  const others = tracks.activeIds.filter(
    (active) => !kind.some((track) => track.id === active),
  )
  return id === null ? others : [...others, id]
}

// The active tracks once the viewer picks an audio track, remembering its language for the
// title as a pick in the browser does. Null for a track the TV does not list.
export function chooseTvAudio(
  tracks: TvTracks,
  id: number,
  titleKey: string,
): number[] | null {
  const track = tracks.audio.find((item) => item.id === id)
  if (!track) return null
  if (track.language) writeTitleAudioLanguage(titleKey, track.language)
  return activeIdsWith(tracks, tracks.audio, id)
}

// The active tracks once the viewer picks a subtitle track or Off, remembering the choice as a
// pick in the browser does: a full track turns subtitles on for later titles, anything else off.
export function chooseTvSubtitles(
  tracks: TvTracks,
  trackId: string | null,
): number[] {
  const track = tracks.text.find((item) => String(item.id) === trackId)
  saveSubtitlePreference(
    withPick(
      loadSubtitlePreference(),
      track ? { language: track.language, isForced: track.forced } : null,
      isForeignAudio(activeOf(tracks, tracks.audio)?.language ?? ''),
    ),
  )
  return activeIdsWith(tracks, tracks.text, track?.id ?? null)
}

// The full subtitle track showing on the TV, if one is.
export function activeFullSubtitles(tracks: TvTracks): TvTrack | undefined {
  const active = activeOf(tracks, tracks.text)
  return active && !active.forced ? active : undefined
}

// The active tracks once the viewer presses the subtitle shortcut, as the shortcut works in the
// browser: off when full subtitles show, else on with the full track last shown, or without one
// in the remembered language.
export function toggleTvSubtitles(
  tracks: TvTracks,
  last: TvTrack | null,
): number[] {
  const active = activeOf(tracks, tracks.text)
  // A forced track showing counts as subtitles off, unless the TV lists nothing fuller.
  if (
    active &&
    (!active.forced || tracks.text.every((track) => track.forced))
  ) {
    return chooseTvSubtitles(tracks, null)
  }
  const foreignAudio = isForeignAudio(
    activeOf(tracks, tracks.audio)?.language ?? '',
  )
  // The TV may number the track anew after a load, so it is found by its name.
  const shown = tracks.text.find(
    (track) =>
      !track.forced &&
      track.name === last?.name &&
      track.language === last.language,
  )
  const picked = shown
    ? String(shown.id)
    : resolveRegularTrack(
        tvSubtitleTracks(tracks),
        activePreference(loadSubtitlePreference(), foreignAudio).language,
      )?.id
  return chooseTvSubtitles(tracks, picked ?? null)
}

// Asks the TV to make these its active tracks. The menus follow once the TV reports the change,
// and stay as they are when it refuses.
export function editTvTracks(
  sender: CastSender,
  live: CastMediaSession,
  activeIds: number[],
): void {
  const request = new sender.chromeCast.media.EditTracksInfoRequest(activeIds)
  live.editTracksInfo(
    request,
    () => {},
    () => {},
  )
}

// The audio and subtitles a title starts with on the TV, by the viewer's remembered choices:
// the audio language the browser would pick, and subtitles on or off as kept for that audio.
export function preferredTracks(
  protoTracks: readonly AudioTrack[],
  titleKey: string,
  mainAudioLanguage: string,
  originalLanguage: string,
): StartingTracks {
  const language = preferredAudioLanguage(
    protoTracks,
    titleKey,
    mainAudioLanguage,
    originalLanguage,
  )
  const subtitles = activePreference(
    loadSubtitlePreference(),
    isForeignAudio(language),
  )
  const audio = baseLanguage(language)
  return {
    audio: audio ? { language: audio } : null,
    // The remembered tag may be a file's raw one, and the TV lists canonical tags.
    text: subtitles.enabled
      ? { language: canonicalLanguage(subtitles.language) }
      : null,
  }
}

// The audio and subtitles on now, for loading the same title again without changing them.
export function currentTracks(tracks: TvTracks): StartingTracks {
  const wish = (track: TvTrack | undefined): TrackWish | null =>
    track ? { language: track.language, name: track.name } : null
  return {
    audio: wish(activeOf(tracks, tracks.audio)),
    text: wish(activeOf(tracks, tracks.text)),
  }
}
