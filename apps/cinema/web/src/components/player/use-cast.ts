import * as React from 'react'
import type { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { cinemaConfig } from '#/config'
import { CAST_MESSAGE_NAMESPACE, type SenderMessage } from '#/receiver/messages'
import { toast } from 'sonner'

import type { PlaybackCapabilitiesInit } from './capabilities'
import { forgetCastFailure, noteLoadRefused, noteTvError } from './cast-failure'
import {
  loadOnTv,
  NO_CAST_MEDIA,
  tvCapabilities,
  tvTarget,
  watchCastMedia,
  type CastMedia,
  type CastRemote,
  type CastStart,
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
import {
  currentTracks,
  editTvTracks,
  NO_TV_TRACKS,
  type TvTracks,
} from './cast-tracks'
import { CAST_LOG_TAG } from './constants'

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
// The connection and title this page last gave the receiver a progress link for.
let linked: { session: CastSession; key: string } | null = null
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
      noteTvError,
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
  // The title's audio and subtitle tracks on the TV. None while the TV does not have it loaded.
  tracks: TvTracks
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
    tracks: loaded ? media.tracks : NO_TV_TRACKS,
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

// Asks the TV to make these its active tracks. Does nothing while the TV has no title loaded.
export function setCastTracks(activeIds: number[]) {
  const live = currentCastSession()?.getMediaSession()
  if (sender && live) {
    editTvTracks(sender, live, activeIds)
  }
}

// Hands the receiver the signed link it saves watch progress to for one title.
function sendProgressLink(session: CastSession, key: string, url: string) {
  linked = { session, key }
  const message: SenderMessage = { type: 'setProgressLink', key, url }
  // A link that does not arrive leaves the browser saving progress itself.
  session.sendMessage(CAST_MESSAGE_NAMESPACE, message).catch(() => {})
}

// Gives the receiver this page's own progress link while the TV plays the page's title without
// this page having loaded it there: after a reload, or when another page started the cast. The
// receiver may hold a link from before, which runs out with no page left to renew it. A page left
// open past its own link's expiry offers nothing: its dead link would take the place of a working
// one from the page that started the cast.
export function useCastProgressLink(
  key: string,
  url: string,
  expiresAt: Date | undefined,
) {
  const onTv = React.useSyncExternalStore(
    subscribe,
    () => state.connected && media.key === key,
  )
  const expiresAtMs = expiresAt?.getTime()
  React.useEffect(() => {
    const session = currentCastSession()
    const given = linked?.session === session && linked.key === key
    const expired = expiresAtMs !== undefined && expiresAtMs <= Date.now()
    if (onTv && session && url && !given && !expired) {
      sendProgressLink(session, key, url)
    }
  }, [onTv, key, url, expiresAtMs])
}

// Asks the server for a title in a form the TV plays, resolving null when it has none.
export type CastPlaybackRequest = (
  capabilities: PlaybackCapabilitiesInit,
) => Promise<CastTitle | null>

// How loading a title on the TV went. Unplayable means the server has no version the TV plays,
// or the TV refused it. Stale means the load was no longer wanted by the time it could be made
// or had finished, so the caller must leave things as they are.
export type CastLoadResult = 'loaded' | 'unplayable' | 'failed' | 'stale'

// Asks the server for a title in a form the connected TV plays, up to a quality cap, and loads it
// there under a key that names it. The start is read once the server has answered, and stale is
// asked after every wait. The first start, a quality change and any later way to play a title
// again all load through here.
export async function castFromServer(
  key: string,
  onCastPlayback: CastPlaybackRequest | undefined,
  cap: QualityTier,
  start: () => CastStart,
  stale: () => boolean = () => false,
): Promise<CastLoadResult> {
  const session = currentCastSession()
  const gone = () => stale() || currentCastSession() !== session
  // What the TV said of an earlier load of this title says nothing of this one.
  forgetCastFailure(key)
  const capabilities = state.abilities && tvCapabilities(state.abilities, cap)
  let title: CastTitle | null
  try {
    title = capabilities
      ? ((await onCastPlayback?.(capabilities)) ?? null)
      : null
  } catch {
    return gone() ? 'stale' : 'failed'
  }
  if (gone()) return 'stale'
  if (!title || !sender || !session) {
    // The ways to end here, told apart in the console.
    const why = !state.abilities
      ? 'the TV has not said what it plays'
      : !capabilities
        ? `the TV plays none of the library's video, by what it said: ${JSON.stringify(state.abilities)}`
        : !title
          ? `the server has no version for ${JSON.stringify(capabilities)}`
          : 'no TV is connected'
    console.warn(`${CAST_LOG_TAG} ${key} was not sent to the TV: ${why}`)
    return 'unplayable'
  }
  const before = linked
  // Claimed before the load, so the page's own link is not offered while the TV takes the title.
  linked = { session, key }
  // A TV that neither plays nor fails leaves this as the last line.
  console.info(
    `${CAST_LOG_TAG} asking ${state.deviceName} to load ${key}, from what the server has for ${JSON.stringify(capabilities)}`,
  )
  try {
    await loadOnTv(sender, session, key, title, start())
  } catch (error) {
    linked = before
    if (gone()) return 'stale'
    const code = noteLoadRefused(key, error)
    console.warn(
      `${CAST_LOG_TAG} ${state.deviceName} refused to load ${key}: ${code}`,
      error,
    )
    return 'unplayable'
  }
  // Every reply from the server has a new link, and the receiver takes the latest.
  if (currentCastSession() === session && title.progressUrl) {
    sendProgressLink(session, key, title.progressUrl)
  }
  return gone() ? 'stale' : 'loaded'
}

// Loads the title the TV is playing again, up to a new quality cap, where the TV has got to and
// with the audio and subtitles it has on. Stale when the TV no longer plays the title by the
// time the server has answered. A TV that drops the title for the new load and then refuses it
// gets the title back up to the old cap.
export async function recastTitle(
  key: string,
  onCastPlayback: CastPlaybackRequest | undefined,
  cap: QualityTier,
  oldCap: QualityTier,
): Promise<CastLoadResult> {
  let start: CastStart | null = null
  // What the TV must still have loaded for a load to be sent: the title, or nothing for the
  // load that puts it back. A load is stale when anything else took its place meanwhile. Null
  // once a load is sent, since the TV then drops what it has for a moment.
  let expected: string | null = key
  const load = (to: QualityTier) =>
    castFromServer(
      key,
      onCastPlayback,
      to,
      () => {
        expected = null
        return (start ??= {
          seconds: media.currentTime,
          tracks: currentTracks(media.tracks),
          paused: media.paused,
        })
      },
      () => expected !== null && media.key !== expected,
    )
  const result = await load(cap)
  if (result === 'unplayable' && start && media.key === '' && !media.failed) {
    expected = ''
    await load(oldCap)
  }
  return result
}
