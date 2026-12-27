import type {
  CastDebugLogger,
  CastLibrary,
  CastReceiverContext,
  ErrorEvent,
  LoadRequestData,
  PlayerManager,
} from './cast'
import {
  DEBUG_LOG_TAG,
  ERROR_DETAIL_MAX_LENGTH,
  ERROR_REPEAT_AFTER_MS,
} from './constants'
import {
  CAST_MESSAGE_NAMESPACE,
  type ReceiverError,
  type ReceiverMessage,
} from './messages'

// What an error event's error field holds, as short text. Google documents it only as an Error
// or an object with error information, so nothing in it is read by name.
export function describeError(error: unknown): string | undefined {
  if (error === undefined || error === null) return undefined
  let text: string
  if (error instanceof Error) {
    text = `${error.name}: ${error.message}`
  } else if (typeof error === 'object') {
    try {
      text = JSON.stringify(error)
    } catch {
      // An object that refers to itself.
      text = String(error)
    }
  } else {
    text = String(error)
  }
  return text.slice(0, ERROR_DETAIL_MAX_LENGTH)
}

// Tells every connected sender what the player says went wrong, so a failure on a real TV can be
// read in the browser: each error the player reports, and a title that ends on an error.
export function startErrorReports(
  cast: CastLibrary,
  context: CastReceiverContext,
  playerManager: PlayerManager,
  logger: CastDebugLogger | undefined,
): void {
  const { EventType, EndedReason } = cast.framework.events
  // The title the TV was last asked for.
  let key = ''
  let phase: ReceiverError['phase'] = 'loading'
  // The message last sent since the last load was asked for, as text, and when. Empty when
  // none was.
  let told = ''
  let toldAt = 0

  const tell = (error: ReceiverError) => {
    const text = JSON.stringify(error)
    const now = Date.now()
    // A player that tries the same piece again reports the same error each time.
    if (text === told && now - toldAt < ERROR_REPEAT_AFTER_MS) return
    told = text
    toldAt = now
    const message: ReceiverMessage = { type: 'error', error }
    try {
      // No sender ID sends to every sender: a page that joined the cast shows the failure too.
      context.sendCustomMessage(CAST_MESSAGE_NAMESPACE, undefined, message)
    } catch {
      // Nothing more can be done from here when the channel itself fails.
    }
    // Shows in the overlay only while it is on.
    logger?.info(DEBUG_LOG_TAG, 'error', text)
  }

  playerManager.addEventListener(EventType.REQUEST_LOAD, (event) => {
    // The request of a load event is a load request, which the event's type does not say.
    const request = event.requestData as LoadRequestData | undefined
    const custom: { key?: unknown } | undefined = request?.media?.customData
    key = typeof custom?.key === 'string' ? custom.key : ''
    phase = 'loading'
    told = ''
  })
  playerManager.addEventListener(EventType.PLAYER_LOAD_COMPLETE, () => {
    phase = 'playing'
  })
  playerManager.addEventListener(EventType.ERROR, (event: ErrorEvent) => {
    const detail = describeError(event.error)
    tell({
      key,
      phase,
      // A field with no value is left out of the message.
      ...(event.detailedErrorCode !== undefined && {
        code: event.detailedErrorCode,
      }),
      ...(event.reason !== undefined && { reason: event.reason }),
      ...(event.severity !== undefined && { severity: event.severity }),
      ...(detail !== undefined && { detail }),
    })
  })
  playerManager.addEventListener(EventType.MEDIA_FINISHED, (event) => {
    // Sent whether or not the player reported an error first: an earlier one may be long past
    // and recovered from, and this says the title did stop.
    if (event.endedReason === EndedReason.ERROR) {
      tell({ key, phase, detail: 'The title ended on an error' })
    }
  })
}
