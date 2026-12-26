import * as React from 'react'
import { cinemaConfig } from '#/config'
import { toast } from 'sonner'

import {
  loadOnTv,
  NO_CAST_MEDIA,
  tvTarget,
  watchCastMedia,
  type CastMedia,
  type CastRemote,
  type CastTitle,
} from './cast-media'
import {
  loadCastSender,
  type CastSender,
  type CastSession,
} from './cast-sender'
import {
  CAST_OFF,
  watchCast,
  type CastConnection,
  type CastState,
} from './cast-session'

// False under the Play now page, whose streams cannot be cast.
export const CastAllowedContext = React.createContext(true)

// One Cast connection for the whole page, as Google's library keeps one itself. It outlives
// the player, so a cast carries on from one title to the next.
let state = CAST_OFF
let media = NO_CAST_MEDIA
let sender: CastSender | null = null
let connection: CastConnection | null = null
let remote: CastRemote | null = null
let started = false
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

function start(appId: string) {
  if (started) return
  started = true
  void loadCastSender().then((loaded) => {
    if (!loaded) return
    sender = loaded
    connection = watchCast(
      loaded,
      appId,
      (next) => {
        state = next
        notify()
      },
      () => toast.error("Couldn't connect to the TV"),
    )
    remote = watchCastMedia(loaded, (next) => {
      media = next
      notify()
    })
  })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// The Cast state for a player. The first use on a deployment with a Cast application ID loads
// Google's library; without an ID, and on Play now, nothing loads and Cast stays off.
export function useCast(): CastState {
  const appId = React.useContext(CastAllowedContext)
    ? cinemaConfig.castAppId
    : ''
  React.useEffect(() => {
    if (appId) start(appId)
  }, [appId])
  const current = React.useSyncExternalStore(subscribe, () => state)
  return appId ? current : CAST_OFF
}

// What the connected TV has loaded and where it is. It changes about once a second while the
// TV plays.
export function useCastMedia(): CastMedia {
  return React.useSyncExternalStore(subscribe, () => media)
}

// One title's playback on the TV, as the panel's controls show it.
export interface TvPlayback {
  // The TV has the title loaded.
  loaded: boolean
  // The title played to its end on the TV, which then dropped it.
  ended: boolean
  // Seconds into the title, and its length. They stay where they last were once the TV drops
  // the title, and the length is zero until the TV knows it.
  currentTime: number
  duration: number
  paused: boolean
  volume: number
  muted: boolean
  canControlVolume: boolean
}

// Follows the title a player has on the TV, named by the key it was loaded under.
export function useTvPlayback(castKey: string): TvPlayback {
  const media = useCastMedia()
  // The TV's last word on this title, kept for when it has dropped it.
  const [last, setLast] = React.useState<CastMedia | null>(null)
  const loaded = media.key === castKey
  if (loaded && media !== last) {
    setLast(media)
  }
  const title = loaded ? media : last
  const ended = title !== null && !loaded && media.ended
  const duration = title?.duration ?? 0
  return {
    loaded,
    ended,
    currentTime: ended ? duration : (title?.currentTime ?? 0),
    duration,
    paused: title?.paused ?? false,
    volume: media.volume,
    muted: media.muted,
    canControlVolume: media.canControlVolume,
  }
}

export function openCastDialog() {
  connection?.openDialog()
}

// The connected session, for loading media and sending messages. Null when no TV is connected.
export function currentCastSession(): CastSession | null {
  return connection?.session() ?? null
}

// Google's remote player and its controller, for reading and driving the TV's playback. Null
// until Google's library has loaded.
export function castRemote(): CastRemote | null {
  return remote
}

// The player's controls and keyboard shortcuts, acting on the connected TV.
export const castTarget = tvTarget(castRemote)

// Starts a title on the connected TV at a position in seconds, under a key that names it.
// Rejects when no TV is connected or the TV refuses the load.
export async function castTitle(
  key: string,
  title: CastTitle,
  startSeconds: number,
): Promise<void> {
  const session = currentCastSession()
  if (!sender || !session) {
    throw new Error('no TV connected')
  }
  await loadOnTv(sender, session, key, title, startSeconds)
}
