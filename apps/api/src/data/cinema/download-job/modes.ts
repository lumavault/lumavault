import type { RequestModeValue } from './types.js'

// Request modes from fastest to slowest. A job takes the fastest mode among its requests.
const MODES_FASTEST_FIRST: readonly RequestModeValue[] = [
  'asap',
  'wait_for_quality',
  'when_ready',
]

/** The modes slower than the given one, which a request in that mode raises. */
export function slowerModes(mode: RequestModeValue): RequestModeValue[] {
  return MODES_FASTEST_FIRST.slice(MODES_FASTEST_FIRST.indexOf(mode) + 1)
}

/** True for Play now and Wait for quality, which race candidates and are watched through the relay. */
export function isRelayMode(mode: RequestModeValue): boolean {
  return mode !== 'when_ready'
}
