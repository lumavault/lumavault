import {
  CAST_MESSAGE_NAMESPACE,
  type ReceiverAbilities,
  type ReceiverError,
  type SenderMessage,
} from '#/receiver/messages'

import {
  parseAbilities,
  parseDebugAnswer,
  parseProgress,
  parseReceiverError,
} from './cast-answers'
import type { CastSender, CastSession, SessionStateEvent } from './cast-sender'
import {
  CAST_ABILITIES_ASKS,
  CAST_ASK_INTERVAL_MS,
  CAST_DEBUG_ASKS,
  CAST_DEBUG_PARAM,
  CAST_FALLBACK_ABILITIES,
  CAST_LOG_TAG,
} from './constants'

export interface CastState {
  // Chrome can cast here and Google's library is ready, so the Cast button shows.
  available: boolean
  connected: boolean
  // This page joined a cast that was already running, rather than starting it.
  joined: boolean
  // The connected TV's name, empty when none is connected.
  deviceName: string
  // What the connected TV plays. Null until the TV answers, or is given up on and taken to
  // play what every Chromecast plays.
  abilities: ReceiverAbilities | null
  // The title the receiver saves watch progress for through the link this page gave it, by the
  // key it is loaded under. Empty while it saves for none, and the browser then saves itself.
  savingKey: string
}

export const CAST_OFF: CastState = {
  available: false,
  connected: false,
  joined: false,
  deviceName: '',
  abilities: null,
  savingKey: '',
}

export interface CastConnection {
  // Opens Chrome's Cast dialog: the device list, or the way to stop once a TV is connected.
  openDialog: () => void
  // The connected session, null when no TV is connected.
  session: () => CastSession | null
}

// Sends a message now and again every interval until stopped, a number of times in all. One
// interval after the last, it gives up. Returns the way to stop.
function sendUntilAnswered(
  send: () => void,
  times: number,
  onGiveUp: () => void,
): () => void {
  send()
  let sent = 1
  const timer = window.setInterval(() => {
    if (sent < times) {
      sent += 1
      send()
      return
    }
    window.clearInterval(timer)
    onGiveUp()
  }, CAST_ASK_INTERVAL_MS)
  return () => window.clearInterval(timer)
}

// Google documents the name as URI-escaped. A name that is not valid escaping is used as it is.
function deviceNameOf(session: CastSession): string {
  const name = session.getCastDevice().friendlyName
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

// Sets up Cast for one receiver application and follows its sessions. A page that loads while
// a cast it started is still running joins that cast again. Every change is passed to onChange,
// and every error the TV's player reports to onTvError. What the TV says of itself and each of
// its errors is also written to the browser console, which is how a failure on a TV is read.
export function watchCast(
  sender: CastSender,
  appId: string,
  onChange: (state: CastState) => void,
  onConnectFailed: () => void,
  onTvError: (error: ReceiverError) => void = () => {},
): CastConnection {
  const { CastContext, CastContextEventType, SessionState } = sender.framework
  const context = CastContext.getInstance()
  let state: CastState = { ...CAST_OFF, available: true }
  let connected: CastSession | null = null
  let stopAsking = () => {}
  let stopDebug = () => {}

  const update = (patch: Partial<CastState>) => {
    state = { ...state, ...patch }
    onChange(state)
  }
  const send = (session: CastSession, message: SenderMessage) => {
    // A message that does not arrive is sent again.
    session.sendMessage(CAST_MESSAGE_NAMESPACE, message).catch(() => {})
  }

  const connect = (session: CastSession, joined: boolean) => {
    stopAsking()
    stopDebug()
    connected = session
    const deviceName = deviceNameOf(session)
    // Why the TV last said it could not show its overlay.
    let debugProblem = 'the TV did not answer'
    let debugAnswered = false
    session.addMessageListener(
      CAST_MESSAGE_NAMESPACE,
      (_namespace, message) => {
        // An answer can still arrive from a TV the viewer has already left.
        if (connected !== session) return
        const abilities = parseAbilities(message)
        if (abilities) {
          stopAsking()
          const text = JSON.stringify(abilities)
          // Each ask the TV heard is answered, and one line is enough.
          if (text !== JSON.stringify(state.abilities)) {
            console.info(`${CAST_LOG_TAG} ${deviceName} plays ${text}`)
          }
          update({ abilities })
        }
        const error = parseReceiverError(message)
        if (error) {
          console.warn(
            `${CAST_LOG_TAG} ${deviceName} reported an error: ${JSON.stringify(error)}`,
          )
          onTvError(error)
        }
        const debug = parseDebugAnswer(message)
        if (debug?.problem !== undefined) {
          debugProblem = debug.problem
        } else if (debug && !debugAnswered) {
          debugAnswered = true
          stopDebug()
          console.info(
            `${CAST_LOG_TAG} ${deviceName} turned its debug overlay ${debug.enabled ? 'on' : 'off'}`,
          )
        }
        const progress = parseProgress(message)
        if (progress?.saving) {
          update({ savingKey: progress.key })
        } else if (progress && progress.key === state.savingKey) {
          update({ savingKey: '' })
        }
      },
    )
    update({
      connected: true,
      joined,
      deviceName,
      abilities: null,
      savingKey: '',
    })
    // A receiver that has only just started may not be listening yet, so the question is asked
    // again. A TV that never answers must not keep the viewer waiting.
    stopAsking = sendUntilAnswered(
      () => send(session, { type: 'getAbilities' }),
      CAST_ABILITIES_ASKS,
      () => {
        const fallback = JSON.stringify(CAST_FALLBACK_ABILITIES)
        console.warn(
          `${CAST_LOG_TAG} ${deviceName} did not say what it plays after ${CAST_ABILITIES_ASKS} asks, so it is taken to play ${fallback}`,
        )
        update({ abilities: CAST_FALLBACK_ABILITIES })
      },
    )
    if (new URLSearchParams(window.location.search).has(CAST_DEBUG_PARAM)) {
      // The same goes for the debug switch. The TV also refuses it until its Cast system is
      // ready, and says so, which is asked again as well.
      stopDebug = sendUntilAnswered(
        () => send(session, { type: 'setDebug', enabled: true }),
        CAST_DEBUG_ASKS,
        () =>
          console.warn(
            `${CAST_LOG_TAG} no debug overlay on ${deviceName} after ${CAST_DEBUG_ASKS} asks: ${debugProblem}`,
          ),
      )
    }
  }
  const disconnect = () => {
    stopAsking()
    stopDebug()
    connected = null
    update({
      connected: false,
      joined: false,
      deviceName: '',
      abilities: null,
      savingKey: '',
    })
  }

  context.setOptions({
    receiverApplicationId: appId,
    autoJoinPolicy: sender.chromeCast.AutoJoinPolicy.ORIGIN_SCOPED,
  })
  context.addEventListener(
    CastContextEventType.SESSION_STATE_CHANGED,
    (event: SessionStateEvent) => {
      switch (event.sessionState) {
        case SessionState.SESSION_STARTED:
          connect(event.session, false)
          break
        case SessionState.SESSION_RESUMED:
          connect(event.session, true)
          break
        case SessionState.SESSION_START_FAILED:
          disconnect()
          // Closing the dialog without picking a TV also ends here.
          if (event.errorCode !== sender.chromeCast.ErrorCode.CANCEL) {
            onConnectFailed()
          }
          break
        case SessionState.SESSION_ENDED:
          disconnect()
          break
      }
    },
  )
  onChange(state)

  return {
    // A failed start arrives as a session event, so the rejection itself says nothing new.
    openDialog: () => void context.requestSession().catch(() => {}),
    session: () => connected,
  }
}
