import * as React from 'react'

import { MIN_BUFFERING_SPELL_MS } from './constants'

export interface BufferingSpellReport {
  // Playback position when the wait began.
  positionSeconds: number
  durationMs: number
  afterSeek: boolean
}

// Receives what a viewer waited for while watching.
export interface PlaybackTimingsListener {
  onFirstFrame: () => void
  onBufferingSpell: (spell: BufferingSpellReport) => void
  // The viewer is leaving the page, so anything queued should go out now.
  onLeave: () => void
}

interface OpenSpell {
  startedAt: number
  positionSeconds: number
  afterSeek: boolean
}

interface TimingState {
  firstFrame: boolean
  seekedSincePlaying: boolean
  spell: OpenSpell | null
}

// Watches the video for its first frame and for each stretch it sat waiting for data.
// State lives across video elements, so a spell that spans a link reload counts once.
export function usePlaybackTimings(
  video: HTMLVideoElement | null,
  listener: PlaybackTimingsListener | undefined,
) {
  const listenerRef = React.useRef(listener)
  listenerRef.current = listener
  const enabled = listener !== undefined
  const stateRef = React.useRef<TimingState>({
    firstFrame: false,
    seekedSincePlaying: false,
    spell: null,
  })

  const closeSpell = React.useCallback(() => {
    const spell = stateRef.current.spell
    if (!spell) {
      return
    }
    stateRef.current.spell = null
    const durationMs = Math.round(performance.now() - spell.startedAt)
    if (durationMs >= MIN_BUFFERING_SPELL_MS) {
      listenerRef.current?.onBufferingSpell({
        positionSeconds: spell.positionSeconds,
        durationMs,
        afterSeek: spell.afterSeek,
      })
    }
  }, [])

  React.useEffect(() => {
    if (!video || !enabled) {
      return
    }
    const state = stateRef.current
    // loadeddata means the first frame can be shown, whether or not autoplay was allowed.
    const onLoadedData = () => {
      if (!state.firstFrame) {
        state.firstFrame = true
        listenerRef.current?.onFirstFrame()
      }
    }
    const onSeeking = () => {
      state.seekedSincePlaying = true
    }
    // The startup wait before the first frame is covered by the first frame time.
    const onWaiting = () => {
      if (state.firstFrame && !video.paused && !state.spell) {
        state.spell = {
          startedAt: performance.now(),
          positionSeconds: video.currentTime,
          afterSeek: state.seekedSincePlaying,
        }
      }
    }
    const onPlaying = () => {
      closeSpell()
      state.seekedSincePlaying = false
    }
    // Pausing ends the wait from the viewer's side.
    const events: Array<[string, () => void]> = [
      ['loadeddata', onLoadedData],
      ['seeking', onSeeking],
      ['waiting', onWaiting],
      ['playing', onPlaying],
      ['pause', closeSpell],
    ]
    for (const [name, handler] of events) {
      video.addEventListener(name, handler)
    }
    return () => {
      for (const [name, handler] of events) {
        video.removeEventListener(name, handler)
      }
    }
  }, [video, enabled, closeSpell])

  React.useEffect(() => {
    if (!enabled) {
      return
    }
    // A wait still open when the viewer leaves is sent with its length so far.
    const leave = () => {
      closeSpell()
      listenerRef.current?.onLeave()
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [enabled, closeSpell])
}
