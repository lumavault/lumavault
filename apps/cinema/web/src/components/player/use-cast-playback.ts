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
  // The session this player has answered, by starting, joining or failing. Each connection is
  // answered once, so two pages with different titles never take the TV from each other in turn.
  const answeredRef = React.useRef<CastSession | null>(null)
  // Where the TV last was in this title.
  const lastRef = React.useRef<{ seconds: number; paused: boolean } | null>(
    null,
  )

  const { castKey } = options
  const { deviceName, abilities } = cast
  const connected = cast.connected && castKey !== undefined

  React.useEffect(() => {
    const enter = (next: Phase) => {
      phaseRef.current = next
      setPhase(next)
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
      const stale = () => !aliveRef.current || currentCastSession() !== session
      const fail = (message: string) => {
        if (stale()) return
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
      if (stale()) return
      try {
        await castTitle(key, title, optionsRef.current.getPosition())
      } catch {
        fail(cannotPlay)
        return
      }
      if (stale()) return
      enter('casting')
      optionsRef.current.onStart()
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
      // Another page put a different title on the TV, so this one goes back to the browser,
      // paused, rather than play beside the TV.
      if (lastRef.current && media.key !== '' && !ours) leave(true)
      return
    }
    if (answeredRef.current === session) return
    if (ours) {
      answeredRef.current = session
      enter('casting')
      optionsRef.current.onStart()
      return
    }
    enter('starting')
    // The session fills these in once the TV answers or is given up on.
    if (!abilities) return
    answeredRef.current = session
    void start(session, castKey, abilities)
  }, [connected, castKey, abilities, deviceName, media])

  return {
    starting: phase === 'starting',
    casting: phase === 'casting',
    deviceName,
  }
}
