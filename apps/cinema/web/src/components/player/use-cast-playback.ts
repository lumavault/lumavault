import * as React from 'react'
import type { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type { ReceiverAbilities } from '#/receiver/messages'
import { toast } from 'sonner'

import type { PlaybackCapabilitiesInit } from './capabilities'
import { tvCapabilities, type CastTitle } from './cast-media'
import type { CastSession } from './cast-sender'
import {
  castTitle,
  currentCastSession,
  useCast,
  useCastMedia,
} from './use-cast'

interface CastPlaybackOptions {
  // Names the title to the TV, so a page that loads later can tell the TV already plays it.
  // A player without one never casts.
  castKey: string | undefined
  // Asks the server for the title in a form the TV plays, resolving null when it has none.
  onCastPlayback:
    | ((capabilities: PlaybackCapabilitiesInit) => Promise<CastTitle | null>)
    | undefined
  // The viewer's own quality cap.
  qualityCap: QualityTier
  // Where the browser is in the title, in seconds.
  getPosition: () => number
  // The TV plays the title now, so the browser's own video must stop.
  onStart: () => void
  // The TV stopped playing the title for this page. The browser carries on at the TV's last
  // position, null when the TV never reported one.
  onStop: (seconds: number | null, paused: boolean) => void
}

export interface CastPlayback {
  // The title is on its way to a connected TV. The browser holds still meanwhile, so the two
  // never play at once.
  starting: boolean
  // The TV plays this player's title, and the browser's own video is off.
  casting: boolean
  deviceName: string
}

type Phase = 'local' | 'starting' | 'casting'

// The connections a player on this page has had its title on. They outlive one player, so the
// next title the viewer opens on this page goes to the TV too.
const playedOn = new WeakSet<CastSession>()

// Moves a player's title to the TV while one is connected, and back when the cast ends. A player
// that opens while the TV already plays its title joins that cast instead of starting it over.
export function useCastPlayback(options: CastPlaybackOptions): CastPlayback {
  const cast = useCast()
  const media = useCastMedia()
  const [phase, setPhase] = React.useState<Phase>('local')
  const phaseRef = React.useRef<Phase>('local')
  const optionsRef = React.useRef(options)
  optionsRef.current = options
  const aliveRef = React.useRef(true)
  React.useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])
  // The session this player has had its turn on, by starting, joining or failing. Each connection
  // gets one turn, so two pages with different titles never take the TV from each other in turn.
  const answeredRef = React.useRef<CastSession | null>(null)
  // Where the TV last was in this title.
  const lastRef = React.useRef<{ seconds: number; paused: boolean } | null>(
    null,
  )

  const { castKey } = options
  const { deviceName, abilities, joined } = cast
  const connected = cast.connected && castKey !== undefined

  React.useEffect(() => {
    const enter = (next: Phase) => {
      phaseRef.current = next
      setPhase(next)
    }
    const watchOnTv = (session: CastSession) => {
      playedOn.add(session)
      answeredRef.current = session
      enter('casting')
      optionsRef.current.onStart()
    }
    const leave = (paused: boolean) => {
      const last = lastRef.current
      lastRef.current = null
      enter('local')
      optionsRef.current.onStop(last?.seconds ?? null, paused)
    }
    const start = async (
      session: CastSession,
      key: string,
      tv: ReceiverAbilities,
    ) => {
      // The player closed, the cast ended, or another page put this very title on the TV
      // meanwhile and this one joined it. Nothing here may undo that.
      const superseded = () =>
        !aliveRef.current ||
        currentCastSession() !== session ||
        phaseRef.current !== 'starting'
      const fail = (message: string) => {
        if (superseded()) return
        toast.error(message)
        enter('local')
      }
      const cannotPlay = `${deviceName} can't play this title`
      const capabilities = tvCapabilities(tv, optionsRef.current.qualityCap)
      let title: CastTitle | null
      try {
        title = capabilities
          ? ((await optionsRef.current.onCastPlayback?.(capabilities)) ?? null)
          : null
      } catch {
        fail("Couldn't start playing on the TV")
        return
      }
      if (!title) {
        fail(cannotPlay)
        return
      }
      if (superseded()) return
      try {
        await castTitle(key, title, optionsRef.current.getPosition())
      } catch {
        fail(cannotPlay)
        return
      }
      if (superseded()) return
      watchOnTv(session)
    }

    const session = connected ? currentCastSession() : null
    if (!session || castKey === undefined) {
      answeredRef.current = null
      if (phaseRef.current === 'casting') {
        leave(lastRef.current?.paused ?? false)
      } else if (phaseRef.current === 'starting') {
        enter('local')
      }
      return
    }
    const ours = media.key === castKey
    if (ours) {
      lastRef.current = { seconds: media.currentTime, paused: media.paused }
    }
    if (phaseRef.current === 'casting') {
      if (!lastRef.current || ours) return
      if (media.failed) {
        // The TV took the title and then gave up on it, so the browser plays on from there.
        toast.error(`${deviceName} can't play this title`)
        leave(false)
      } else if (media.key !== '') {
        // Another page put a different title on the TV, so this one goes back to the browser,
        // paused, rather than play beside the TV.
        leave(true)
      }
      return
    }
    // The TV plays this title already, started by this page before a reload or by another page.
    if (ours) {
      watchOnTv(session)
      return
    }
    if (answeredRef.current === session) return
    // A cast this page was only joined to, and has not played on, is another page's. Without
    // this, every open Cinema tab would put its own title on the TV when one of them connects.
    if (joined && !playedOn.has(session)) return
    enter('starting')
    // The session fills these in once the TV answers or is given up on.
    if (!abilities) return
    answeredRef.current = session
    void start(session, castKey, abilities)
  }, [connected, joined, castKey, abilities, deviceName, media])

  return {
    starting: phase === 'starting',
    casting: phase === 'casting',
    deviceName,
  }
}
