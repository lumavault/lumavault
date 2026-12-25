import { fireEvent } from '@testing-library/react'
import { HLS_MIME_TYPE } from '#/components/player/constants'
import { vi } from 'vitest'

// jsdom's text track list has no events, so each media element gets a fake one.
const textTrackLists = new WeakMap<HTMLMediaElement, EventTarget>()

export function textTrackList(media: HTMLMediaElement): EventTarget {
  let list = textTrackLists.get(media)
  if (!list) {
    list = Object.assign(new EventTarget(), { length: 0 })
    textTrackLists.set(media, list)
  }
  return list
}

// jsdom has no media playback, so tests drive the video element by hand.
export function stubMediaPlayback() {
  vi.spyOn(HTMLMediaElement.prototype, 'textTracks', 'get').mockImplementation(
    function (this: HTMLMediaElement) {
      return textTrackList(this) as unknown as TextTrackList
    },
  )
  const play = vi
    .spyOn(HTMLMediaElement.prototype, 'play')
    .mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  // jsdom has no MediaSource, so hls.js is unsupported and the player plays HLS natively.
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockImplementation(
    (type) => (type === HLS_MIME_TYPE ? 'maybe' : ''),
  )
  return { play }
}

export interface FakeVideoOptions {
  durationSeconds?: number
  videoWidth?: number
  videoHeight?: number
}

function setVideoSize(
  video: HTMLVideoElement,
  videoWidth: number,
  videoHeight: number,
) {
  Object.defineProperty(video, 'videoWidth', {
    configurable: true,
    get: () => videoWidth,
  })
  Object.defineProperty(video, 'videoHeight', {
    configurable: true,
    get: () => videoHeight,
  })
}

// Gives the element a duration, size, and settable time, then fires loadedmetadata.
export function loadVideo(
  video: HTMLVideoElement,
  {
    durationSeconds = 7200,
    videoWidth = 3840,
    videoHeight = 2160,
  }: FakeVideoOptions = {},
) {
  let currentTime = 0
  Object.defineProperty(video, 'duration', {
    configurable: true,
    get: () => durationSeconds,
  })
  setVideoSize(video, videoWidth, videoHeight)
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = value
    },
  })
  fireEvent.loadedMetadata(video)
}

// Changes the picture size mid-film and fires resize, as a quality switch does.
export function resizeVideo(
  video: HTMLVideoElement,
  videoWidth: number,
  videoHeight: number,
) {
  setVideoSize(video, videoWidth, videoHeight)
  fireEvent(video, new Event('resize'))
}

// Moves playback to a time and fires timeupdate, as the browser would while playing.
export function playTo(video: HTMLVideoElement, seconds: number) {
  video.currentTime = seconds
  fireEvent.timeUpdate(video)
}

export function failVideo(video: HTMLVideoElement, code: number) {
  Object.defineProperty(video, 'error', {
    configurable: true,
    get: () => ({ code }),
  })
  fireEvent.error(video)
}

// Flips the paused flag the way the browser does, then fires the matching event.
export function setPlaying(video: HTMLVideoElement, playing: boolean) {
  Object.defineProperty(video, 'paused', {
    configurable: true,
    get: () => !playing,
  })
  fireEvent(video, new Event(playing ? 'play' : 'pause'))
}
