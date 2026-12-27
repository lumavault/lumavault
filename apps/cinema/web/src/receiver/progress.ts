import type {
  CastDebugLogger,
  CastLibrary,
  CastReceiverContext,
  PlayerManager,
} from './cast'
import {
  DEBUG_LOG_TAG,
  PROGRESS_LINK_DEAD_STATUSES,
  PROGRESS_POST_INTERVAL_MS,
} from './constants'
import { CAST_MESSAGE_NAMESPACE, type ReceiverMessage } from './messages'

// Posts one position to a progress link. Resolves the HTTP status, or zero when no answer came.
export type ProgressPost = (
  url: string,
  positionMs: number,
  durationMs: number,
) => Promise<number>

// The link is on the API's address, another origin than this page. A text body goes out as plain
// text, which a browser posts across origins without asking the server first. No cookie is sent:
// the link carries its own signature.
export const postProgress: ProgressPost = (url, positionMs, durationMs) =>
  fetch(url, {
    method: 'POST',
    body: JSON.stringify({ positionMs, durationMs }),
    credentials: 'omit',
  }).then(
    (response) => response.status,
    () => 0,
  )

interface ProgressLink {
  // The title the link saves progress for, as the key in the media's custom data names it.
  key: string
  url: string
  // The sender that handed the link over, which is told whether saving works.
  senderId: string
}

export interface ProgressReports {
  // Takes the link a sender handed over. It replaces the link held before.
  setLink: (senderId: string, key: string, url: string) => void
}

// Saves watch progress from the TV itself, so it keeps saving when the browser that started the
// cast is closed or asleep: every 10 seconds while a title plays, when it pauses, and when it
// plays to its end.
export function startProgressReports(
  cast: CastLibrary,
  context: CastReceiverContext,
  playerManager: PlayerManager,
  logger: CastDebugLogger | undefined,
  post: ProgressPost = postProgress,
): ProgressReports {
  const { EventType, EndedReason } = cast.framework.events
  const { PlayerState } = cast.framework.messages
  let link: ProgressLink | null = null
  // What the link's sender was last told. Null until the first post through the link is answered.
  let told: boolean | null = null
  // The title that has finished loading. Empty from the moment a new load is asked for, so the
  // gap while the TV swaps one stream for another saves nothing.
  let loadedKey = ''
  // The loaded title's length, kept because the player forgets it when the title ends.
  let durationMs = 0
  // The last position posted, so the same one is not posted twice in a row.
  let postedMs = -1

  const tell = (to: ProgressLink, saving: boolean) => {
    const message: ReceiverMessage = { type: 'progress', key: to.key, saving }
    try {
      context.sendCustomMessage(CAST_MESSAGE_NAMESPACE, to.senderId, message)
    } catch {
      // The sender may have left. Google's docs do not say what sending to it does then.
    }
  }

  // The player's position in milliseconds. Also notes the title's length once it is known: the
  // player gives no number for it while nothing plays.
  const position = () => {
    const seconds = playerManager.getDurationSec()
    if (Number.isFinite(seconds) && seconds > 0) {
      durationMs = Math.round(seconds * 1000)
    }
    return Math.round(playerManager.getCurrentTimeSec() * 1000)
  }

  // The server saves whatever it is sent, so the guard is here: only for the title the link
  // belongs to, once it has loaded, with a position past the start and a known length. A zero
  // would wipe the viewer's saved position.
  const save = (positionMs: number) => {
    const to = link
    if (
      !to ||
      to.key !== loadedKey ||
      positionMs <= 0 ||
      durationMs <= 0 ||
      positionMs === postedMs
    ) {
      return
    }
    postedMs = positionMs
    void post(to.url, positionMs, durationMs).then((status) => {
      // Another link took this one's place while the post was on its way.
      if (link !== to) return
      const saving = status >= 200 && status < 300
      if (saving !== told) {
        told = saving
        tell(to, saving)
        logger?.info(DEBUG_LOG_TAG, 'progress post', String(status))
      }
      // Posting to a dead link again cannot work. Any other failure may pass, such as a busy
      // proxy, and with no browser left nothing would bring a new link, so the next post tries
      // again.
      if (PROGRESS_LINK_DEAD_STATUSES.includes(status)) link = null
    })
  }

  window.setInterval(() => {
    if (playerManager.getPlayerState() === PlayerState.PLAYING) {
      save(position())
    }
  }, PROGRESS_POST_INTERVAL_MS)
  playerManager.addEventListener(EventType.PAUSE, () => save(position()))
  playerManager.addEventListener(EventType.REQUEST_LOAD, () => {
    loadedKey = ''
    durationMs = 0
    postedMs = -1
  })
  playerManager.addEventListener(EventType.PLAYER_LOAD_COMPLETE, () => {
    const custom: { key?: unknown } | undefined =
      playerManager.getMediaInformation()?.customData
    loadedKey = typeof custom?.key === 'string' ? custom.key : ''
    position()
  })
  playerManager.addEventListener(EventType.MEDIA_FINISHED, (event) => {
    // Only a title that played through is saved as finished. One dropped for a new load, stopped
    // or failed keeps the position last posted.
    if (event.endedReason === EndedReason.END_OF_STREAM) {
      save(durationMs)
    }
  })

  return {
    setLink: (senderId, key, url) => {
      // A sender whose link is taken over by another sender saves progress itself again.
      if (link && told && link.senderId !== senderId) {
        tell(link, false)
      }
      link = { key, url, senderId }
      told = null
      postedMs = -1
      // Proves the link at once when its title is already playing, so the sender soon knows.
      save(position())
    },
  }
}
