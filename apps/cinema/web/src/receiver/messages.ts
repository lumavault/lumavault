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
