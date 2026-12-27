import type {
  CastLibrary,
  CustomMessage,
  LoadRequestData,
  ReceiverTrack,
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
  // The tracks it finds in every playlist. It may list fewer audio tracks than the playlist has.
  audioTracks?: FakeReceiverTrack[]
  textTracks?: FakeReceiverTrack[]
}

export type FakeReceiverTrack = Pick<
  ReceiverTrack,
  'trackId' | 'name' | 'language' | 'roles'
>

// A stand-in for the cast global Google's scripts define on a real TV. It keeps what the
// receiver registered so a test can play the sender.
export function fakeCast(tv: FakeTv = {}) {
  let loadInterceptor: ((request: LoadRequestData) => unknown) | undefined
  const messageListeners = new Map<string, (event: CustomMessage) => void>()
  let started = false
  let loggerMade = false
  const playerListeners = new Map<string, Array<(event: unknown) => void>>()
  const emit = (type: string, event: unknown = {}) => {
    for (const listener of playerListeners.get(type) ?? []) listener(event)
  }
  let loaded: unknown = null
  // What the player says of itself. As Google's does, it gives a position of zero and no number
  // for the length while nothing plays.
  let playerState = 'IDLE'
  let currentTime = 0
  let duration = Number.NaN
  // As Google's managers do, these throw for a track the TV does not list.
  const known = (tracks: FakeReceiverTrack[] | undefined, id: number) => {
    if (!tracks?.some((track) => track.trackId === id)) {
      throw new Error(`no track ${id}`)
    }
  }
  const audioTracks = {
    getTracks: () => tv.audioTracks ?? [],
    setActiveById: vi.fn((id: number) => known(tv.audioTracks, id)),
  }
  const textTracks = {
    getTracks: () => tv.textTracks ?? [],
    setActiveByIds: vi.fn((ids: number[]) =>
      ids.forEach((id) => known(tv.textTracks, id)),
    ),
  }
  const playerManager = {
    setMessageInterceptor: (
      _type: string,
      interceptor: (request: LoadRequestData) => unknown,
    ) => {
      loadInterceptor = interceptor
    },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      playerListeners.set(type, [
        ...(playerListeners.get(type) ?? []),
        listener,
      ])
    },
    getMediaInformation: () => loaded,
    getPlayerState: () => playerState,
    getCurrentTimeSec: () => currentTime,
    getDurationSec: () => duration,
    getAudioTracksManager: () => audioTracks,
    getTextTracksManager: () => textTracks,
  }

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
    getPlayerManager: () => playerManager,
    addCustomMessageListener: (
      namespace: string,
      listener: (event: CustomMessage) => void,
    ) => {
      messageListeners.set(namespace, listener)
    },
    sendCustomMessage: vi.fn(
      (_namespace: string, _senderId: string | undefined, _data: unknown) => {},
    ),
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
      events: {
        EventType: {
          PLAYER_LOAD_COMPLETE: 'PLAYER_LOAD_COMPLETE',
          REQUEST_LOAD: 'REQUEST_LOAD',
          ERROR: 'ERROR',
          PAUSE: 'PAUSE',
          MEDIA_FINISHED: 'MEDIA_FINISHED',
        },
        EndedReason: {
          END_OF_STREAM: 'END_OF_STREAM',
          INTERRUPTED: 'INTERRUPTED',
          STOPPED: 'STOPPED',
          ERROR: 'ERROR',
        },
      },
      messages: {
        MessageType: { LOAD: 'LOAD' },
        PlayerState: {
          IDLE: 'IDLE',
          PLAYING: 'PLAYING',
          PAUSED: 'PAUSED',
          BUFFERING: 'BUFFERING',
        },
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
    playerManager,
    audioTracks,
    textTracks,
    // Delivers a load request the way the player would, and returns what the receiver made of it.
    load(request: unknown) {
      if (!loadInterceptor) throw new Error('no load interceptor registered')
      return loadInterceptor(request as LoadRequestData)
    },
    // The TV has read the playlist of what a sender loaded, and knows the tracks.
    finishLoad(media: unknown) {
      loaded = media
      if (!playerListeners.has('PLAYER_LOAD_COMPLETE')) {
        throw new Error('no load listener registered')
      }
      emit('PLAYER_LOAD_COMPLETE')
    },
    // A sender asks for a title, with these media details. The TV drops what it had, and has
    // nothing loaded until finishLoad.
    requestLoad(media?: unknown) {
      emit('REQUEST_LOAD', { requestData: { media } })
      if (loaded) emit('MEDIA_FINISHED', { endedReason: 'INTERRUPTED' })
      loaded = null
      playerState = 'IDLE'
      currentTime = 0
      duration = Number.NaN
    },
    // The TV has a title of this length loaded under a key, at a position, playing or paused.
    plays(key: string, seconds: number, length: number, paused = false) {
      this.requestLoad({ customData: { key } })
      duration = length
      currentTime = seconds
      playerState = paused ? 'PAUSED' : 'PLAYING'
      this.finishLoad({ customData: { key } })
    },
    // The loaded title moves to a position and plays on.
    playsTo(seconds: number) {
      currentTime = seconds
      playerState = 'PLAYING'
    },
    pausesAt(seconds: number) {
      currentTime = seconds
      playerState = 'PAUSED'
      emit('PAUSE')
    },
    // The TV waits for more video at a position.
    buffersAt(seconds: number) {
      currentTime = seconds
      playerState = 'BUFFERING'
    },
    // The loaded title is over: played through (END_OF_STREAM), stopped or failed.
    finishes(endedReason = 'END_OF_STREAM') {
      loaded = null
      playerState = 'IDLE'
      currentTime = 0
      duration = Number.NaN
      emit('MEDIA_FINISHED', { endedReason })
    },
    // The player reports an error, with the fields of Google's error event.
    reportsError(event: unknown) {
      emit('ERROR', event)
    },
    // Delivers a message from a sender on a channel.
    send(namespace: string, senderId: string, data: unknown) {
      const listener = messageListeners.get(namespace)
      if (!listener) throw new Error(`no listener on ${namespace}`)
      listener({ type: 'message', senderId, data })
    },
  }
}
