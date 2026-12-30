import {
  FORCED_NAME,
  FORCED_SUBTITLE_ROLE,
  PROGRESS_LINK_PATTERN,
} from './constants'

// The one custom Cast message channel between a sender and the receiver page. Both sides import
// these shapes. Every message is a JSON object with a type.
export const CAST_MESSAGE_NAMESPACE = 'urn:x-cast:lumavault.cinema'

// What the TV plays, in the terms PlaybackCapabilities uses.
export interface ReceiverAbilities {
  // Codec names the TV decodes, for example h264 and hevc.
  videoCodecs: string[]
  hdr: boolean
  dolbyVision: boolean
  // Largest picture the TV plays in any of those codecs. Both are zero when it plays none.
  maxWidth: number
  maxHeight: number
}

export type SenderMessage =
  // Asks what the TV plays. The receiver answers the asking sender with an abilities message.
  | { type: 'getAbilities' }
  // Shows or hides the debug overlay on the TV. The receiver answers the asking sender with a
  // debug message.
  | { type: 'setDebug'; enabled: boolean }
  // Hands over the signed link the receiver saves watch progress to for one title, named by the
  // key the title is loaded under. The link lets its holder save a position for one viewer, so
  // it travels here and never in the media details, which every connected sender can read.
  | { type: 'setProgressLink'; key: string; url: string }

// An error Google's player reported on the TV, in the terms of its error event.
export interface ReceiverError {
  // The title the TV was last asked to load, by the key it is loaded under. Empty when the load
  // named none.
  key: string
  // Loading until the TV has read the playlist and is ready to play, playing from then on.
  phase: 'loading' | 'playing'
  // Google's detailed error code, such as 905 for a failed load. Left out when the event has none.
  code?: number
  // Google's error reason, such as GENERIC_LOAD_ERROR. Left out when the event has none.
  reason?: string
  // Google's severity: 1 for an error the player tries to recover from, 2 for one it cannot.
  severity?: number
  // Whatever else the event says about the error, as text cut to a fixed length. The player's
  // own error code shows here when Google's library passes it on.
  detail?: string
}

export type ReceiverMessage =
  | { type: 'abilities'; abilities: ReceiverAbilities }
  // Whether the receiver saves watch progress for a title through the link a sender gave it.
  // Only that sender is told, after the first post through its link and on every change after.
  | { type: 'progress'; key: string; saving: boolean }
  // The player reported an error, or a title ended on one, which comes with no code. Every
  // connected sender is told.
  | { type: 'error'; error: ReceiverError }
  // The answer to setDebug. The problem is why the overlay could not be switched, and is left
  // out when it was.
  | { type: 'debug'; enabled: boolean; problem?: string }

// Any sender connected to the TV can write to the channel, so a message is checked before use.
export function parseSenderMessage(data: unknown): SenderMessage | null {
  if (typeof data !== 'object' || data === null) return null
  const message = data as Record<string, unknown>
  if (message.type === 'getAbilities') return { type: 'getAbilities' }
  if (message.type === 'setDebug' && typeof message.enabled === 'boolean') {
    return { type: 'setDebug', enabled: message.enabled }
  }
  if (
    message.type === 'setProgressLink' &&
    typeof message.key === 'string' &&
    message.key !== '' &&
    typeof message.url === 'string' &&
    PROGRESS_LINK_PATTERN.test(message.url)
  ) {
    return { type: 'setProgressLink', key: message.key, url: message.url }
  }
  return null
}

// One track a title should start with. The TV numbers its tracks only once it has read the
// playlist, so a sender names a track the way the playlist does.
export interface TrackWish {
  // The track's language tag. Empty when any language will do.
  language: string
  // The track's name on the TV, which a sender knows only for a title the TV already played.
  name?: string
}

// The audio and subtitles a title starts with on the TV. A sender puts it in the load's media
// custom data under tracks.
export interface StartingTracks {
  // Null leaves the audio track the TV picks itself.
  audio: TrackWish | null
  // Null turns subtitles off.
  text: TrackWish | null
}

// Undefined for anything that is neither a wish nor null.
function parseTrackWish(data: unknown): TrackWish | null | undefined {
  if (data === null) return null
  if (typeof data !== 'object') return undefined
  const { language, name } = data as { language?: unknown; name?: unknown }
  if (typeof language !== 'string') return undefined
  return typeof name === 'string' ? { language, name } : { language }
}

// The starting tracks in a load, or null when it names none. Any sender can load a title, so the
// shape is checked before use.
export function parseStartingTracks(data: unknown): StartingTracks | null {
  if (typeof data !== 'object' || data === null) return null
  const tracks = data as { audio?: unknown; text?: unknown }
  const audio = parseTrackWish(tracks.audio)
  const text = parseTrackWish(tracks.text)
  return audio === undefined || text === undefined ? null : { audio, text }
}

// Whether a subtitle track on the TV is a forced one. Google's docs do not say that the role is
// set for an HLS playlist, so the name the playlist gives the track counts too.
export function isForcedTextTrack(track: {
  name?: string | null
  roles?: readonly string[] | null
}): boolean {
  return (
    (track.roles?.includes(FORCED_SUBTITLE_ROLE) ?? false) ||
    FORCED_NAME.test(track.name ?? '')
  )
}
