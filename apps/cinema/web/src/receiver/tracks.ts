import type { LoadRequestData, PlayerManager, ReceiverTrack } from './cast'
import { CAPTION_STYLE } from './constants'
import {
  isForcedTextTrack,
  type StartingTracks,
  type TrackWish,
} from './messages'

function languageOf(track: ReceiverTrack): string {
  return (track.language ?? '').toLowerCase()
}

// The part of a language tag before any region or script, so en-US and en count as one language.
function primary(language: string): string {
  return language.split(/[-_]/)[0] ?? ''
}

// The very track a wish names, which only a title the TV played before can have.
function findNamed(
  tracks: ReceiverTrack[],
  wish: TrackWish,
): ReceiverTrack | undefined {
  if (wish.name === undefined) return undefined
  const language = wish.language.toLowerCase()
  return tracks.find(
    (track) => track.name === wish.name && languageOf(track) === language,
  )
}

// The first track in a wish's language: the same tag, else the same language of another region.
function findByLanguage(
  tracks: ReceiverTrack[],
  wish: TrackWish,
): ReceiverTrack | undefined {
  const language = wish.language.toLowerCase()
  if (!language) return undefined
  return (
    tracks.find((track) => languageOf(track) === language) ??
    tracks.find((track) => primary(languageOf(track)) === primary(language))
  )
}

// Subtitles to turn on: the named track, else a full track in the language, else the first full
// track. A forced track is only picked by name, since it leaves most lines out.
function pickText(
  tracks: ReceiverTrack[],
  wish: TrackWish,
): ReceiverTrack | undefined {
  const full = tracks.filter((track) => !isForcedTextTrack(track))
  return findNamed(tracks, wish) ?? findByLanguage(full, wish) ?? full[0]
}

// Turns on the audio and subtitles a load asked to start with, once the TV has read the playlist
// and knows its tracks. The TV may list fewer audio tracks than the playlist has, and audio it
// does not list keeps the TV's own choice.
export function applyStartingTracks(
  playerManager: PlayerManager,
  tracks: StartingTracks,
): void {
  // Google's managers throw for a track they do not know, and a missed choice must not stop
  // the title.
  try {
    const audio = playerManager.getAudioTracksManager()
    const listed = audio.getTracks()
    const wanted =
      tracks.audio &&
      (findNamed(listed, tracks.audio) ?? findByLanguage(listed, tracks.audio))
    if (wanted) audio.setActiveById(wanted.trackId)
  } catch {
    // The TV keeps the audio it picked.
  }
  try {
    const text = playerManager.getTextTracksManager()
    const wanted = tracks.text && pickText(text.getTracks(), tracks.text)
    text.setActiveByIds(wanted ? [wanted.trackId] : [])
  } catch {
    // The TV keeps the subtitles it picked.
  }
}

// Gives every load the subtitle look for a TV, whichever sender loads it.
export function withCaptionStyle(request: LoadRequestData): LoadRequestData {
  request.media.textTrackStyle = CAPTION_STYLE
  return request
}
