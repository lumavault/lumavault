import type {
  CastLibrary,
  CustomMessage,
  LoadRequestData,
} from '#/receiver/cast'
import { vi } from 'vitest'

// What the stand-in TV says it plays.
export interface FakeTv {
  // The tallest picture it plays in each codec it decodes, by the codec string's first part:
  // avc1, hvc1, av01 or vp09.
  maxHeightByCodec?: Record<string, number>
  // It decodes Dolby Vision profile 5 (dvh1).
  decodesDolbyVision?: boolean
  // Null stands for a Cast system that is not ready yet.
  deviceCapabilities?: {
    is_hdr_supported?: boolean
    is_dv_supported?: boolean
  } | null
  // False stands for a page where Google's debug script did not load.
  debugScript?: boolean
}

// A stand-in for the cast global Google's scripts define on a real TV. It keeps what the
// receiver registered so a test can play the sender.
export function fakeCast(tv: FakeTv = {}) {
  let loadInterceptor: ((request: LoadRequestData) => unknown) | undefined
  const messageListeners = new Map<string, (event: CustomMessage) => void>()
  let started = false
  let loggerMade = false

  const logger = {
    loggerLevelByEvents: {} as Record<string, string>,
    setEnabled: vi.fn(),
    showDebugLogs: vi.fn(),
    info: vi.fn(),
  }
  const context = {
    canDisplayType: vi.fn(
      (_mimeType: string, codecs = '', _width?: number, height = 0) => {
        const family = codecs.split('.')[0] ?? ''
        if (family === 'dvh1') return tv.decodesDolbyVision === true
        const maxHeight = tv.maxHeightByCodec?.[family]
        return maxHeight !== undefined && height <= maxHeight
      },
    ),
    getDeviceCapabilities: vi.fn(() => tv.deviceCapabilities ?? null),
    getPlayerManager: () => ({
      setMessageInterceptor: (
        _type: string,
        interceptor: (request: LoadRequestData) => unknown,
      ) => {
        loadInterceptor = interceptor
      },
    }),
    addCustomMessageListener: (
      namespace: string,
      listener: (event: CustomMessage) => void,
    ) => {
      messageListeners.set(namespace, listener)
    },
    sendCustomMessage: vi.fn(),
    start: vi.fn(() => {
      started = true
    }),
  }
  const debug = {
    CastDebugLogger: {
      // As in Google's library, the logger cannot be made for the first time after start.
      getInstance: () => {
        if (started && !loggerMade) {
          throw new Error(
            'New namespaces can not be requested after start has been called',
          )
        }
        loggerMade = true
        return logger
      },
    },
  }

  const library = {
    framework: {
      CastReceiverContext: { getInstance: () => context },
      CastReceiverOptions: class {},
      LoggerLevel: { INFO: 'INFO' },
      messages: {
        MessageType: { LOAD: 'LOAD' },
        HlsSegmentFormat: { FMP4: 'fmp4' },
        HlsVideoSegmentFormat: { FMP4: 'fmp4' },
      },
      system: { MessageType: { JSON: 'JSON' } },
    },
    ...(tv.debugScript === false ? {} : { debug }),
  } as unknown as CastLibrary

  return {
    library,
    context,
    logger,
    // Delivers a load request the way the player would, and returns what the receiver made of it.
    load(request: unknown) {
      if (!loadInterceptor) throw new Error('no load interceptor registered')
      return loadInterceptor(request as LoadRequestData)
    },
    // Delivers a message from a sender on a channel.
    send(namespace: string, senderId: string, data: unknown) {
      const listener = messageListeners.get(namespace)
      if (!listener) throw new Error(`no listener on ${namespace}`)
      listener({ type: 'message', senderId, data })
    },
  }
}
