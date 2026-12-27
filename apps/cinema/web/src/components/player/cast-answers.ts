import type { ReceiverAbilities, ReceiverError } from '#/receiver/messages'

// What the receiver says on the message channel, read from the JSON text Google's library hands
// over. An older receiver page may still be open on the TV, so every shape is checked before use.

// A message from the receiver as an object, empty for anything that is not one.
function parseObject(message: string): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(message)
    if (typeof data === 'object' && data !== null) {
      return data as Record<string, unknown>
    }
  } catch {
    // Not JSON.
  }
  return {}
}

// The abilities in a message from the receiver, or null for anything else.
export function parseAbilities(message: string): ReceiverAbilities | null {
  const { type, abilities } = parseObject(message)
  if (type !== 'abilities' || typeof abilities !== 'object' || !abilities) {
    return null
  }
  const { videoCodecs, hdr, dolbyVision, maxWidth, maxHeight } =
    abilities as Record<keyof ReceiverAbilities, unknown>
  if (
    !Array.isArray(videoCodecs) ||
    !videoCodecs.every((codec) => typeof codec === 'string') ||
    typeof hdr !== 'boolean' ||
    typeof dolbyVision !== 'boolean' ||
    typeof maxWidth !== 'number' ||
    typeof maxHeight !== 'number'
  ) {
    return null
  }
  return { videoCodecs, hdr, dolbyVision, maxWidth, maxHeight }
}

// The receiver's word on whether it saves watch progress for a title, or null for anything else.
export function parseProgress(
  message: string,
): { key: string; saving: boolean } | null {
  const { type, key, saving } = parseObject(message)
  if (
    type !== 'progress' ||
    typeof key !== 'string' ||
    typeof saving !== 'boolean'
  ) {
    return null
  }
  return { key, saving }
}

// An error the receiver passes on from the TV's player, or null for anything else.
export function parseReceiverError(message: string): ReceiverError | null {
  const { type, error } = parseObject(message)
  if (type !== 'error' || typeof error !== 'object' || !error) return null
  const { key, phase, code, reason, severity, detail } = error as Record<
    keyof ReceiverError,
    unknown
  >
  if (typeof key !== 'string' || (phase !== 'loading' && phase !== 'playing')) {
    return null
  }
  return {
    key,
    phase,
    ...(typeof code === 'number' && { code }),
    ...(typeof reason === 'string' && { reason }),
    ...(typeof severity === 'number' && { severity }),
    ...(typeof detail === 'string' && { detail }),
  }
}

// The receiver's answer to the debug switch, or null for anything else. A problem is why the
// TV could not switch its overlay.
export function parseDebugAnswer(
  message: string,
): { enabled: boolean; problem?: string } | null {
  const { type, enabled, problem } = parseObject(message)
  if (type !== 'debug' || typeof enabled !== 'boolean') return null
  return typeof problem === 'string' ? { enabled, problem } : { enabled }
}
