import { cinemaRequestPriority } from '#/db/schemas/cinema/requests.js'

import type { RequestModeValue, RequestPriorityValue } from './types.js'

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

/** True when priority is the same as or higher than other. */
export function isPriorityAtLeast(
  priority: RequestPriorityValue,
  other: RequestPriorityValue,
): boolean {
  // Postgres declares priorities high first, so the enum order is the ranking.
  const order = cinemaRequestPriority.enumValues
  return order.indexOf(priority) <= order.indexOf(other)
}

/** Play now or Wait for quality, the modes watched through the relay. */
export type RelayModeValue = Exclude<RequestModeValue, 'when_ready'>

/** True for Play now and Wait for quality, which race candidates and are watched through the relay. */
export function isRelayMode(mode: RequestModeValue): mode is RelayModeValue {
  return mode !== 'when_ready'
}
