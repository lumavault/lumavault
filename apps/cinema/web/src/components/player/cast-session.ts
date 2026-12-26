import {
  CAST_MESSAGE_NAMESPACE,
  type ReceiverAbilities,
  type SenderMessage,
} from '#/receiver/messages'

import type { CastSender, CastSession, SessionStateEvent } from './cast-sender'
import {
  CAST_ABILITIES_ASK_INTERVAL_MS,
  CAST_ABILITIES_ASKS,
  CAST_DEBUG_PARAM,
  CAST_FALLBACK_ABILITIES,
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

// The abilities in a message from the receiver, or null for anything else. An older receiver
// page may still be open on the TV, so the shape is checked before use.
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
// a cast it started is still running joins that cast again. Every change is passed to onChange.
export function watchCast(
  sender: CastSender,
  appId: string,
  onChange: (state: CastState) => void,
  onConnectFailed: () => void,
): CastConnection {
  const { CastContext, CastContextEventType, SessionState } = sender.framework
  const context = CastContext.getInstance()
  let state: CastState = { ...CAST_OFF, available: true }
  let connected: CastSession | null = null
  let asking: number | undefined

  const update = (patch: Partial<CastState>) => {
    state = { ...state, ...patch }
    onChange(state)
  }
  const send = (session: CastSession, message: SenderMessage) => {
    // A question that does not arrive is asked again, and nothing depends on the debug overlay.
    session.sendMessage(CAST_MESSAGE_NAMESPACE, message).catch(() => {})
  }

  const stopAsking = () => {
    window.clearInterval(asking)
    asking = undefined
  }

  const connect = (session: CastSession, joined: boolean) => {
    stopAsking()
    connected = session
    session.addMessageListener(
      CAST_MESSAGE_NAMESPACE,
      (_namespace, message) => {
        // An answer can still arrive from a TV the viewer has already left.
        if (connected !== session) return
        const abilities = parseAbilities(message)
        if (abilities) {
          stopAsking()
          update({ abilities })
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
      deviceName: deviceNameOf(session),
      abilities: null,
      savingKey: '',
    })
    send(session, { type: 'getAbilities' })
    // A receiver that has only just started may not be listening yet, so the question is asked
    // again. A TV that never answers must not keep the viewer waiting.
    let asks = 1
    asking = window.setInterval(() => {
      if (asks < CAST_ABILITIES_ASKS) {
        asks += 1
        send(session, { type: 'getAbilities' })
        return
      }
      stopAsking()
      update({ abilities: CAST_FALLBACK_ABILITIES })
    }, CAST_ABILITIES_ASK_INTERVAL_MS)
    if (new URLSearchParams(window.location.search).has(CAST_DEBUG_PARAM)) {
      send(session, { type: 'setDebug', enabled: true })
    }
  }
  const disconnect = () => {
    stopAsking()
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
