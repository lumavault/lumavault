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
  video: HTMLVideoElement | null,
  onActivity: () => void,
  onToggleSubtitles?: () => void,
) {
  const onActivityRef = React.useRef(onActivity)
  onActivityRef.current = onActivity
  const onToggleSubtitlesRef = React.useRef(onToggleSubtitles)
  onToggleSubtitlesRef.current = onToggleSubtitles

  React.useEffect(() => {
    if (!video) {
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
        ' ': () => togglePlay(video),
        k: () => togglePlay(video),
        ArrowLeft: () => seekBy(video, -1),
        ArrowRight: () => seekBy(video, 1),
        ArrowUp: () => changeVolume(video, 1),
        ArrowDown: () => changeVolume(video, -1),
        f: toggleFullscreen,
        m: () => toggleMute(video),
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
  }, [video])
}
