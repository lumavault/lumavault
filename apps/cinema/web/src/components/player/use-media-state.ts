import * as React from 'react'

export interface MediaState {
  paused: boolean
  ended: boolean
  waiting: boolean
  currentTime: number
  duration: number
  bufferedEnd: number
  volume: number
  muted: boolean
  rate: number
  fullscreen: boolean
}

const INITIAL: MediaState = {
  paused: true,
  ended: false,
  waiting: false,
  currentTime: 0,
  duration: 0,
  bufferedEnd: 0,
  volume: 1,
  muted: false,
  rate: 1,
  fullscreen: false,
}

const MEDIA_EVENTS = [
  'play',
  'pause',
  'ended',
  'playing',
  'timeupdate',
  'durationchange',
  'loadedmetadata',
  'progress',
  'volumechange',
  'ratechange',
  'seeked',
]

function bufferedEndOf(video: HTMLVideoElement): number {
  const { buffered, currentTime } = video
  for (let i = 0; i < buffered.length; i += 1) {
    if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) {
      return buffered.end(i)
    }
  }
  return currentTime
}

function read(video: HTMLVideoElement, waiting: boolean): MediaState {
  return {
    paused: video.paused,
    ended: video.ended,
    waiting,
    currentTime: video.currentTime,
    duration: Number.isFinite(video.duration) ? video.duration : 0,
    bufferedEnd: bufferedEndOf(video),
    volume: video.volume,
    muted: video.muted,
    rate: video.playbackRate,
    fullscreen: Boolean(document.fullscreenElement),
  }
}

// Mirrors the video element into React state so the custom controls can render it.
export function useMediaState(video: HTMLVideoElement | null): MediaState {
  const [state, setState] = React.useState(INITIAL)

  React.useEffect(() => {
    if (!video) {
      return
    }
    let waiting = false
    const update = () => setState(read(video, waiting))
    const onWaiting = () => {
      waiting = true
      update()
    }
    const onReady = () => {
      waiting = false
      update()
    }
    update()
    for (const name of MEDIA_EVENTS) {
      video.addEventListener(name, name === 'playing' ? onReady : update)
    }
    video.addEventListener('waiting', onWaiting)
    video.addEventListener('canplay', onReady)
    document.addEventListener('fullscreenchange', update)
    return () => {
      for (const name of MEDIA_EVENTS) {
        video.removeEventListener(name, name === 'playing' ? onReady : update)
      }
      video.removeEventListener('waiting', onWaiting)
      video.removeEventListener('canplay', onReady)
      document.removeEventListener('fullscreenchange', update)
    }
  }, [video])

  return state
}
