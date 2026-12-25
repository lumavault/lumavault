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
  // Shows or hides the debug overlay on the TV.
  | { type: 'setDebug'; enabled: boolean }

export type ReceiverMessage = {
  type: 'abilities'
  abilities: ReceiverAbilities
}

// Any sender connected to the TV can write to the channel, so a message is checked before use.
export function parseSenderMessage(data: unknown): SenderMessage | null {
  if (typeof data !== 'object' || data === null) return null
  const message = data as { type?: unknown; enabled?: unknown }
  if (message.type === 'getAbilities') return { type: 'getAbilities' }
  if (message.type === 'setDebug' && typeof message.enabled === 'boolean') {
    return { type: 'setDebug', enabled: message.enabled }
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

// The role Google's library gives a subtitle track that only translates foreign lines.
const FORCED_SUBTITLE_ROLE = 'forced_subtitle'
// The playlist names such a track with this word among its qualifiers, as in English (Forced).
const FORCED_NAME = /\bForced\b/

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
