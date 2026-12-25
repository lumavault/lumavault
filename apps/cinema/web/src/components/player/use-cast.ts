import * as React from 'react'
import { cinemaConfig } from '#/config'
import { toast } from 'sonner'

import { loadCastSender, type CastSession } from './cast-sender'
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
let connection: CastConnection | null = null
let started = false
const listeners = new Set<() => void>()

function start(appId: string) {
  if (started) return
  started = true
  void loadCastSender().then((sender) => {
    if (!sender) return
    connection = watchCast(
      sender,
      appId,
      (next) => {
        state = next
        for (const listener of listeners) listener()
      },
      () => toast.error("Couldn't connect to the TV"),
    )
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

export function openCastDialog() {
  connection?.openDialog()
}

// The connected session, for loading media and sending messages. Null when no TV is connected.
export function currentCastSession(): CastSession | null {
  return connection?.session() ?? null
}
