import { detectAbilities } from './abilities'
import type {
  CastDebugLogger,
  CastLibrary,
  CustomMessage,
  LoadRequestData,
} from './cast'
import {
  DEBUG_EVENT_CATEGORY,
  DEBUG_LOG_TAG,
  HLS_CONTENT_TYPE,
} from './constants'
import { describeError, startErrorReports } from './errors'
import {
  CAST_MESSAGE_NAMESPACE,
  parseSenderMessage,
  parseStartingTracks,
  type ReceiverMessage,
} from './messages'
import { startProgressReports } from './progress'
import { applyStartingTracks, withCaptionStyle } from './tracks'

// Every title is HLS with fragmented MP4 pieces. Without these marks Google's older HLS player
// reads the pieces as transport stream. The start position in the request is left as sent.
export function markAsFmp4(
  cast: CastLibrary,
  request: LoadRequestData,
): LoadRequestData {
  const { messages } = cast.framework
  request.media.contentType = HLS_CONTENT_TYPE
  request.media.hlsSegmentFormat = messages.HlsSegmentFormat.FMP4
  request.media.hlsVideoSegmentFormat = messages.HlsVideoSegmentFormat.FMP4
  return request
}

// Shows or hides Google's debug overlay, which lists player events over the picture. Returns why
// it could not, or nothing when it did.
function setDebugOverlay(
  cast: CastLibrary,
  logger: CastDebugLogger | undefined,
  enabled: boolean,
): string | undefined {
  if (!logger) return "Google's debug script did not load on the TV"
  try {
    if (enabled) {
      logger.loggerLevelByEvents = {
        [DEBUG_EVENT_CATEGORY]: cast.framework.LoggerLevel.INFO,
      }
      logger.setEnabled(true)
      logger.showDebugLogs(true)
    } else {
      logger.showDebugLogs(false)
      logger.setEnabled(false)
    }
  } catch (error) {
    // Google's logger throws while the Cast system gives no device details, as it may just after
    // the receiver starts. A sender that is told so asks again.
    return describeError(error) ?? 'unknown error'
  }
  return undefined
}

// Sets up the receiver page: plays what a sender loads and answers on the message channel.
export function startReceiver(cast: CastLibrary): void {
  const { framework } = cast
  const context = framework.CastReceiverContext.getInstance()
  // Google's debug logger opens a message channel of its own when it is first made, which the
  // library refuses once the receiver has started. So it is made here and kept.
  const logger = cast.debug?.CastDebugLogger.getInstance()

  const playerManager = context.getPlayerManager()
  playerManager.setMessageInterceptor(
    framework.messages.MessageType.LOAD,
    (request) => withCaptionStyle(markAsFmp4(cast, request)),
  )
  // Google's guide names this event as the place to choose tracks: the playlist is read and
  // nothing has played yet.
  playerManager.addEventListener(
    framework.events.EventType.PLAYER_LOAD_COMPLETE,
    () => {
      const custom: { tracks?: unknown } | undefined =
        playerManager.getMediaInformation()?.customData
      const tracks = parseStartingTracks(custom?.tracks)
      if (tracks) applyStartingTracks(playerManager, tracks)
    },
  )

  const progress = startProgressReports(cast, context, playerManager, logger)
  startErrorReports(cast, context, playerManager, logger)

  context.addCustomMessageListener(
    CAST_MESSAGE_NAMESPACE,
    (event: CustomMessage) => {
      const message = parseSenderMessage(event.data)
      if (message?.type === 'getAbilities') {
        const abilities = detectAbilities(context)
        const answer: ReceiverMessage = { type: 'abilities', abilities }
        context.sendCustomMessage(
          CAST_MESSAGE_NAMESPACE,
          event.senderId,
          answer,
        )
        // Shows in the overlay only while it is on.
        logger?.info(DEBUG_LOG_TAG, 'abilities', JSON.stringify(abilities))
      } else if (message?.type === 'setDebug') {
        const problem = setDebugOverlay(cast, logger, message.enabled)
        const answer: ReceiverMessage = {
          type: 'debug',
          enabled: message.enabled,
          ...(problem !== undefined && { problem }),
        }
        context.sendCustomMessage(
          CAST_MESSAGE_NAMESPACE,
          event.senderId,
          answer,
        )
      } else if (message?.type === 'setProgressLink') {
        progress.setLink(event.senderId, message.key, message.url)
      }
    },
  )

  const options = new framework.CastReceiverOptions()
  // Google's docs disagree on which HLS player is the default, and the older one gets no more
  // fixes, so the newer one is named here.
  options.useShakaForHls = true
  options.customNamespaces = {
    [CAST_MESSAGE_NAMESPACE]: framework.system.MessageType.JSON,
  }
  context.start(options)
}
