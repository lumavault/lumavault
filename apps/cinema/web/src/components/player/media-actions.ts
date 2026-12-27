import * as React from 'react'

import { SEEK_STEP_SECONDS, VOLUME_STEP } from './constants'

// Actions shared by the on-screen controls and the keyboard shortcuts.

export function togglePlay(video: HTMLVideoElement) {
  if (video.paused || video.ended) {
    video.play().catch(() => {})
  } else {
    video.pause()
  }
}

export function seekTo(video: HTMLVideoElement, seconds: number) {
  const duration = Number.isFinite(video.duration) ? video.duration : seconds
  video.currentTime = Math.min(Math.max(0, seconds), duration)
}

export function seekBy(video: HTMLVideoElement, direction: 1 | -1) {
  seekTo(video, video.currentTime + direction * SEEK_STEP_SECONDS)
}

export function setVolume(video: HTMLVideoElement, volume: number) {
  video.volume = Math.min(Math.max(0, volume), 1)
  video.muted = video.volume === 0
}

export function changeVolume(video: HTMLVideoElement, direction: 1 | -1) {
  setVolume(video, (video.muted ? 0 : video.volume) + direction * VOLUME_STEP)
}

export function toggleMute(video: HTMLVideoElement) {
  if (video.muted && video.volume === 0) {
    video.volume = 1
  }
  video.muted = !video.muted
}

// What the controls and the keyboard shortcuts act on: the page's own video, or a TV.
export interface PlaybackTarget {
  togglePlay: () => void
  seekTo: (seconds: number) => void
  seekBy: (direction: 1 | -1) => void
  setVolume: (volume: number) => void
  changeVolume: (direction: 1 | -1) => void
  toggleMute: () => void
}

export function videoTarget(video: HTMLVideoElement): PlaybackTarget {
  return {
    togglePlay: () => togglePlay(video),
    seekTo: (seconds) => seekTo(video, seconds),
    seekBy: (direction) => seekBy(video, direction),
    setVolume: (volume) => setVolume(video, volume),
    changeVolume: (direction) => changeVolume(video, direction),
    toggleMute: () => toggleMute(video),
  }
}

export interface WebKitAirPlayVideo extends HTMLVideoElement {
  webkitShowPlaybackTargetPicker?: () => void
  webkitCurrentPlaybackTargetIsWireless?: boolean
}

export interface WebKitPlaybackTargetAvailabilityEvent extends Event {
  availability?: 'available' | 'not-available'
}

export function supportsAirPlay(video: HTMLVideoElement): boolean {
  return (
    typeof (video as WebKitAirPlayVideo).webkitShowPlaybackTargetPicker ===
    'function'
  )
}

export function isAirPlaying(video: HTMLVideoElement): boolean {
  return Boolean(
    (video as WebKitAirPlayVideo).webkitCurrentPlaybackTargetIsWireless,
  )
}

export function showAirPlayPicker(video: HTMLVideoElement) {
  ;(video as WebKitAirPlayVideo).webkitShowPlaybackTargetPicker?.()
}

// The whole page goes full screen, so menus that render outside the player still show.
export function toggleFullscreen() {
  if (document.fullscreenElement) {
    void document.exitFullscreen?.()
  } else {
    void document.documentElement.requestFullscreen?.()
  }
}

// Keys typed into these keep their usual meaning instead of controlling playback.
function ownsKeys(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, select, [role="menu"]') !== null)
  )
}

// Space or K play and pause, arrows seek and change volume, F toggles full screen, M mutes, C toggles subtitles.
export function usePlayerShortcuts(
  target: PlaybackTarget | null,
  onActivity: () => void,
  onToggleSubtitles?: () => void,
) {
  const onActivityRef = React.useRef(onActivity)
  onActivityRef.current = onActivity
  const onToggleSubtitlesRef = React.useRef(onToggleSubtitles)
  onToggleSubtitlesRef.current = onToggleSubtitles

  React.useEffect(() => {
    if (!target) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        ownsKeys(event.target)
      ) {
        return
      }
      const actions: Record<string, () => void> = {
        ' ': target.togglePlay,
        k: target.togglePlay,
        ArrowLeft: () => target.seekBy(-1),
        ArrowRight: () => target.seekBy(1),
        ArrowUp: () => target.changeVolume(1),
        ArrowDown: () => target.changeVolume(-1),
        f: toggleFullscreen,
        m: target.toggleMute,
        ...(onToggleSubtitlesRef.current
          ? { c: () => onToggleSubtitlesRef.current?.() }
          : {}),
      }
      const action =
        actions[event.key.length === 1 ? event.key.toLowerCase() : event.key]
      if (!action) {
        return
      }
      event.preventDefault()
      action()
      onActivityRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [target])
}
