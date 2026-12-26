import type { CastSender } from '#/components/player/cast-sender'
import { CAST_MESSAGE_NAMESPACE } from '#/receiver/messages'
import { vi } from 'vitest'

type SessionListener = (event: {
  session: FakeCastSession | null
  sessionState: string
  errorCode?: string
}) => void

// A stand-in for one connection to a TV.
export interface FakeCastSession {
  // Every message the page sent to the receiver, oldest first.
  sent: unknown[]
  // Delivers a message from the receiver, as the JSON text Google's library hands over.
  receive: (message: unknown) => void
  // Delivers text from the receiver as it is, for messages that are not JSON.
  receiveText: (text: string) => void
}

// A stand-in for the two globals Google's sender script defines in Chrome. It keeps what the
// page registered, so a test can play the viewer in Chrome's Cast dialog and the TV answering.
// Events follow the order Google's library gives them in.
export function fakeCastSender() {
  const listeners: SessionListener[] = []
  let session: FakeCastSession | null = null
  // Set while Chrome's dialog is open.
  let dialog: { resolve: () => void; reject: (code: string) => void } | null =
    null

  const emit = (sessionState: string, errorCode?: string) => {
    for (const listener of [...listeners]) {
      listener({ session, sessionState, errorCode })
    }
  }
  const makeSession = (deviceName: string): FakeCastSession => {
    const messageListeners: Array<(namespace: string, text: string) => void> =
      []
    const sent: unknown[] = []
    const receiveText = (text: string) => {
      for (const listener of messageListeners) {
        listener(CAST_MESSAGE_NAMESPACE, text)
      }
    }
    return Object.assign(
      {
        sendMessage: (namespace: string, data: unknown) => {
          if (namespace === CAST_MESSAGE_NAMESPACE) sent.push(data)
          return Promise.resolve(undefined)
        },
        addMessageListener: (
          namespace: string,
          listener: (namespace: string, text: string) => void,
        ) => {
          if (namespace === CAST_MESSAGE_NAMESPACE) {
            messageListeners.push(listener)
          }
        },
        getCastDevice: () => ({ friendlyName: deviceName }),
      },
      {
        sent,
        receiveText,
        receive: (message: unknown) => receiveText(JSON.stringify(message)),
      },
    )
  }

  const context = {
    setOptions: vi.fn(),
    addEventListener: (_type: string, listener: SessionListener) => {
      listeners.push(listener)
    },
    requestSession: vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          dialog = { resolve, reject }
        }),
    ),
  }
  const framework = {
    CastContext: { getInstance: () => context },
    CastContextEventType: { SESSION_STATE_CHANGED: 'sessionstatechanged' },
    SessionState: {
      NO_SESSION: 'NO_SESSION',
      SESSION_STARTING: 'SESSION_STARTING',
      SESSION_STARTED: 'SESSION_STARTED',
      SESSION_START_FAILED: 'SESSION_START_FAILED',
      SESSION_ENDING: 'SESSION_ENDING',
      SESSION_ENDED: 'SESSION_ENDED',
      SESSION_RESUMED: 'SESSION_RESUMED',
    },
  }
  const chromeCast = {
    AutoJoinPolicy: { ORIGIN_SCOPED: 'origin_scoped' },
    ErrorCode: { CANCEL: 'cancel', SESSION_ERROR: 'session_error' },
  }
  const failStart = (code: string) => {
    // As in Google's library, a request made while a TV is connected reports no failed start.
    if (!session) {
      emit(framework.SessionState.SESSION_START_FAILED, code)
    }
    dialog?.reject(code)
    dialog = null
  }

  return {
    library: { framework, chromeCast } as unknown as CastSender,
    context,
    // Makes the page look like Chrome with Google's script loaded. The script itself never
    // runs in jsdom, so a test then calls ready as the script would.
    install() {
      vi.stubGlobal('cast', { framework })
      vi.stubGlobal('chrome', { cast: chromeCast })
      Object.defineProperty(navigator, 'presentation', {
        configurable: true,
        value: {},
      })
    },
    uninstall() {
      vi.unstubAllGlobals()
      Reflect.deleteProperty(navigator, 'presentation')
    },
    // Google's script reporting whether this browser can cast.
    ready(available = true) {
      window.__onGCastApiAvailable?.(available)
    },
    // The viewer picks a TV in Chrome's dialog and the receiver starts on it.
    pickTv(deviceName: string): FakeCastSession {
      emit(framework.SessionState.SESSION_STARTING)
      session = makeSession(deviceName)
      emit(framework.SessionState.SESSION_STARTED)
      dialog?.resolve()
      dialog = null
      return session
    },
    // A freshly loaded page finds the cast it started before.
    rejoin(deviceName: string): FakeCastSession {
      session = makeSession(deviceName)
      emit(framework.SessionState.SESSION_RESUMED)
      return session
    },
    // The viewer closes Chrome's dialog without picking a TV.
    closeDialog() {
      failStart(chromeCast.ErrorCode.CANCEL)
    },
    // The viewer picks a TV and the receiver does not start.
    failToStart() {
      emit(framework.SessionState.SESSION_STARTING)
      failStart(chromeCast.ErrorCode.SESSION_ERROR)
    },
    // The viewer stops the cast from Chrome's dialog, or the TV goes away.
    stop() {
      if (!session) return
      emit(framework.SessionState.SESSION_ENDING)
      emit(framework.SessionState.SESSION_ENDED)
      session = null
      dialog?.resolve()
      dialog = null
    },
  }
}
