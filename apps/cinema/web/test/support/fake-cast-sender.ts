import type { CastSender } from '#/components/player/cast-sender'
import { CAST_MESSAGE_NAMESPACE } from '#/receiver/messages'
import { vi } from 'vitest'

type SessionListener = (event: {
  session: FakeCastSession | null
  sessionState: string
  errorCode?: string
}) => void

// A load request as the page builds it with the stand-in's classes.
export interface FakeLoadRequest {
  media: {
    contentId: string
    contentType: string
    metadata?: {
      metadataType: number
      title?: string
      subtitle?: string
      images?: Array<{ url: string }>
    }
    customData?: unknown
    tracks?: FakeTrack[]
  }
  currentTime?: number
  autoplay?: boolean
}

// A track as the TV lists it once it has read a playlist.
export interface FakeTrack {
  trackId: number
  type: 'AUDIO' | 'TEXT'
  name?: string
  language?: string
  // The receiver reports roles, though Google's sender types leave them out.
  roles?: string[]
}

// The media the TV has loaded, as the object Google's library keeps for it. The library writes
// the reason the TV dropped it to the same object.
interface FakeMedia {
  idleReason: string | null
  media: FakeLoadRequest['media']
  activeTrackIds: number[]
  addUpdateListener: (listener: () => void) => void
  editTracksInfo: (
    request: { activeTrackIds: number[] },
    onSuccess: () => void,
    onError: () => void,
  ) => void
}

// What the TV is playing when a page joins a running cast.
export interface FakePlaying {
  key: string
  seconds: number
  paused?: boolean
}

// How long every title on the stand-in TV is, in seconds.
export const FAKE_TV_DURATION_SECONDS = 7200

// A stand-in for one connection to a TV.
export interface FakeCastSession {
  // Every message the page sent to the receiver, oldest first.
  sent: unknown[]
  // Delivers a message from the receiver, as the JSON text Google's library hands over.
  receive: (message: unknown) => void
  // Delivers text from the receiver as it is, for messages that are not JSON.
  receiveText: (text: string) => void
  // Every title the page asked the TV to load, oldest first.
  loads: FakeLoadRequest[]
  // Makes the TV refuse every load from now on, as it does for a title it cannot play.
  refuseLoads: () => void
  // Makes the TV drop what it had loaded for the next load and then refuse it. Later loads work.
  failNextLoad: () => void
  // Makes the TV take its time over the next load: it drops what it had loaded and has nothing
  // loaded until the returned function is called.
  holdLoad: () => () => void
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

  // The one remote player Google's library keeps, and the listeners on its controller.
  const remote: {
    isMediaLoaded: boolean
    mediaInfo: FakeLoadRequest['media'] | undefined
    currentTime: number
    duration: number
    isPaused: boolean
    volumeLevel: number
    isMuted: boolean
    canControlVolume: boolean
  } = {
    isMediaLoaded: false,
    mediaInfo: undefined,
    currentTime: 0,
    duration: 0,
    isPaused: false,
    volumeLevel: 1,
    isMuted: false,
    canControlVolume: true,
  }
  const remoteListeners: Array<() => void> = []
  // What the page asked of the TV through the controller, oldest first.
  const seeks: number[] = []
  const volumes: number[] = []
  // The active tracks the page asked the TV for, oldest first.
  const trackEdits: number[][] = []
  // The tracks the TV finds in every playlist it loads.
  let listed: FakeTrack[] = []
  let live: FakeMedia | null = null
  let tvUpdatesTracks = () => {}
  const tvReports = (patch: Partial<typeof remote>) => {
    Object.assign(remote, patch)
    for (const listener of [...remoteListeners]) listener()
  }
  // The audio a TV plays when nobody chose: the first track. No subtitles show.
  const defaultActiveIds = () =>
    listed
      .filter((track) => track.type === 'AUDIO')
      .slice(0, 1)
      .map((track) => track.trackId)
  const tvPlays = (
    mediaInfo: FakeLoadRequest['media'],
    seconds: number,
    paused = false,
  ) => {
    const updateListeners: Array<() => void> = []
    const media: FakeMedia = {
      idleReason: null,
      media: { ...mediaInfo, tracks: listed },
      activeTrackIds: defaultActiveIds(),
      addUpdateListener: (listener) => updateListeners.push(listener),
      // As in Google's library, the TV answers with a status update, which raises no event on
      // the remote player.
      editTracksInfo: (request, onSuccess) => {
        trackEdits.push(request.activeTrackIds)
        media.activeTrackIds = request.activeTrackIds
        for (const listener of [...updateListeners]) listener()
        onSuccess()
      },
    }
    // The media's own listeners, for a change the TV reports about its tracks alone.
    tvUpdatesTracks = () => {
      for (const listener of [...updateListeners]) listener()
    }
    live = media
    tvReports({
      isMediaLoaded: true,
      mediaInfo: media.media,
      currentTime: seconds,
      duration: FAKE_TV_DURATION_SECONDS,
      isPaused: paused,
    })
  }
  const tvUnloads = (idleReason = 'FINISHED') => {
    if (live) live.idleReason = idleReason
    tvReports({
      isMediaLoaded: false,
      mediaInfo: undefined,
      currentTime: 0,
      duration: 0,
      isPaused: false,
    })
  }
  const mediaOf = (key: string): FakeLoadRequest['media'] => ({
    contentId: `https://api.test/cinema/hls/${key}/master.m3u8`,
    contentType: 'application/x-mpegurl',
    customData: { key },
  })

  const emit = (sessionState: string, errorCode?: string) => {
    for (const listener of [...listeners]) {
      listener({ session, sessionState, errorCode })
    }
  }
  const makeSession = (deviceName: string): FakeCastSession => {
    const messageListeners: Array<(namespace: string, text: string) => void> =
      []
    const sent: unknown[] = []
    const loads: FakeLoadRequest[] = []
    let refusing = false
    let failingNext = false
    let held: Array<() => void> | null = null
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
        getMediaSession: () => (live && !live.idleReason ? live : null),
        // As in Google's library, the promise settles once the TV has answered, and a refused
        // load rejects with an error code.
        loadMedia: (request: FakeLoadRequest) => {
          loads.push(request)
          if (refusing) {
            return Promise.reject(chromeCast.ErrorCode.LOAD_MEDIA_FAILED)
          }
          // A load takes the place of what the TV had, which it drops first.
          if (live && !live.idleReason) tvUnloads('INTERRUPTED')
          if (failingNext) {
            failingNext = false
            return Promise.reject(chromeCast.ErrorCode.LOAD_MEDIA_FAILED)
          }
          const play = () =>
            tvPlays(
              request.media,
              request.currentTime ?? 0,
              request.autoplay === false,
            )
          if (!held) {
            play()
            return Promise.resolve(undefined)
          }
          const waiting = held
          held = null
          return new Promise<undefined>((resolve) => {
            waiting.push(() => {
              play()
              resolve(undefined)
            })
          })
        },
      },
      {
        loads,
        refuseLoads: () => {
          refusing = true
        },
        failNextLoad: () => {
          failingNext = true
        },
        holdLoad: () => {
          const waiting: Array<() => void> = []
          held = waiting
          return () => {
            for (const finish of waiting) finish()
          }
        },
        sent,
        receiveText,
        receive: (message: unknown) => receiveText(JSON.stringify(message)),
      },
    )
  }

  const context = {
    setOptions: vi.fn(),
    getCurrentSession: () => session,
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
    RemotePlayer: class {
      constructor() {
        return remote
      }
    },
    // As in Google's library, a value the page writes to the player raises no event, play, pause
    // and mute show at once, and play, pause and seek need a loaded title.
    RemotePlayerController: class {
      addEventListener(_type: string, listener: () => void) {
        remoteListeners.push(listener)
      }
      playOrPause() {
        if (remote.isMediaLoaded) tvReports({ isPaused: !remote.isPaused })
      }
      seek() {
        if (remote.isMediaLoaded) seeks.push(remote.currentTime)
      }
      setVolumeLevel() {
        if (session) volumes.push(remote.volumeLevel)
      }
      muteOrUnmute() {
        if (session) tvReports({ isMuted: !remote.isMuted })
      }
    },
    RemotePlayerEventType: { ANY_CHANGE: 'anyChanged' },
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
    ErrorCode: {
      CANCEL: 'cancel',
      SESSION_ERROR: 'session_error',
      LOAD_MEDIA_FAILED: 'load_media_failed',
    },
    Image: class {
      constructor(public url: string) {}
    },
    media: {
      IdleReason: {
        CANCELLED: 'CANCELLED',
        INTERRUPTED: 'INTERRUPTED',
        FINISHED: 'FINISHED',
        ERROR: 'ERROR',
      },
      MediaInfo: class {
        constructor(
          public contentId: string,
          public contentType: string,
        ) {}
      },
      GenericMediaMetadata: class {
        metadataType = 0
      },
      LoadRequest: class {
        autoplay = true
        constructor(public media: FakeLoadRequest['media']) {}
      },
      EditTracksInfoRequest: class {
        constructor(public activeTrackIds: number[]) {}
      },
    },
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
    // The positions the page asked the TV to seek to, and the volumes it asked for.
    seeks,
    volumes,
    // The active tracks the page asked the TV for.
    trackEdits,
    // Whether the TV is paused and muted, as the page's controls left it.
    tvPaused: () => remote.isPaused,
    tvMuted: () => remote.isMuted,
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
    // Chrome joins this page to a running cast, and to what the TV is playing: a freshly loaded
    // page finding the cast it started before, or another tab's cast reaching this one.
    rejoin(deviceName: string, playing?: FakePlaying): FakeCastSession {
      session = makeSession(deviceName)
      if (playing) {
        tvPlays(mediaOf(playing.key), playing.seconds, playing.paused)
      }
      emit(framework.SessionState.SESSION_RESUMED)
      return session
    },
    // The TV reports where it is in what it has loaded.
    tvAt(seconds: number, paused = false) {
      tvReports({ currentTime: seconds, isPaused: paused })
    },
    // The TV reports its own volume, as when someone uses its remote. A fixed volume is one only
    // the TV's remote changes.
    tvVolume(level: number, { muted = false, fixed = false } = {}) {
      tvReports({
        volumeLevel: level,
        isMuted: muted,
        canControlVolume: !fixed,
      })
    },
    // The TV lists these tracks for every title it loads from now on, and for the one it has
    // loaded. The first audio track plays and no subtitles show, unless active says otherwise.
    tvLists(tracks: FakeTrack[], active?: number[]) {
      listed = tracks
      if (live && !live.idleReason) {
        live.media.tracks = tracks
        live.activeTrackIds = active ?? defaultActiveIds()
        tvUpdatesTracks()
      }
    },
    // The TV reports other active tracks, as when the receiver or another sender changes them.
    tvActivates(active: number[]) {
      if (live) live.activeTrackIds = active
      tvUpdatesTracks()
    },
    // Another page connected to the TV loads a title of its own.
    tvLoadsAnother(key: string) {
      tvPlays(mediaOf(key), 0)
    },
    // The TV drops what it had loaded, as when a title ends.
    tvUnloads: () => tvUnloads(),
    // The TV gives up on what it had loaded, as when it cannot decode the title after all.
    tvFails: () => tvUnloads('ERROR'),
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
      // Google's remote player forgets the media only after the session events.
      tvUnloads('CANCELLED')
      // The next test finds a TV nobody has touched.
      tvReports({ volumeLevel: 1, isMuted: false, canControlVolume: true })
      seeks.length = 0
      volumes.length = 0
      trackEdits.length = 0
      listed = []
      dialog?.resolve()
      dialog = null
    },
  }
}
