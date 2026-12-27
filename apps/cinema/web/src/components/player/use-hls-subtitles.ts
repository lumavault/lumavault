import * as React from 'react'
import { create } from '@bufbuild/protobuf'
import {
  SubtitleTrackSchema,
  type SubtitleTrack,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type Hls from 'hls.js'

import { HLS_SUBTITLE_TRACK_ID_PREFIX } from './constants'
import { parseCuePayload, type SubtitleCue } from './webvtt'

export interface HlsSubtitles {
  activeCues: SubtitleCue[]
  // Chooses the subtitle track of a stream hls.js has read but not started loading.
  chooseBeforeLoad: (hls: Hls) => void
  // Called when hls.js is about to turn off a track that failed to load.
  trackDropped: () => void
}

interface UseHlsSubtitlesOptions {
  video: HTMLVideoElement | null
  hls: Hls | null
  // True when the browser plays the HLS stream itself, as Safari on iPhone does.
  nativeHls: boolean
  tracks: readonly SubtitleTrack[]
  activeTrackId: string | null
  // Touch screens show the chosen track as the browser's own captions.
  showNative: boolean
  // The stream plays on an Apple TV, which draws the chosen native track itself.
  airplaying: boolean
  // Takes a stream's tracks and returns the one to show.
  onTracks: (tracks: SubtitleTrack[]) => string | null
  onSelectTrack: (trackId: string | null) => void
}

// Safari gives forced tracks their own kind.
function isForcedTextTrack(track: TextTrack): boolean {
  return (track.kind as string) === 'forced'
}

function isSubtitleTextTrack(track: TextTrack): boolean {
  return (
    track.kind === 'subtitles' ||
    track.kind === 'captions' ||
    isForcedTextTrack(track)
  )
}

function toTrack(
  index: number,
  name: string,
  language: string,
  forced: boolean,
): SubtitleTrack {
  return create(SubtitleTrackSchema, {
    id: `${HLS_SUBTITLE_TRACK_ID_PREFIX}${index}`,
    language,
    label: name,
    isForced: forced,
  })
}

function listHlsJsTracks(hls: Hls): SubtitleTrack[] {
  return hls.allSubtitleTracks.map((track, index) =>
    toTrack(index, track.name, track.lang ?? '', track.forced),
  )
}

function listBrowserTracks(video: HTMLVideoElement): SubtitleTrack[] {
  return playlistTextTracks(video).map((track, index) =>
    toTrack(index, track.label, track.language, isForcedTextTrack(track)),
  )
}

// Text tracks the browser made from the playlist, leaving out those hls.js adds as track
// elements, which carry the same names.
function playlistTextTracks(video: HTMLVideoElement): TextTrack[] {
  const added = new Set(
    Array.from(video.querySelectorAll('track'), (element) => element.track),
  )
  return Array.from(video.textTracks).filter(
    (item) => isSubtitleTextTrack(item) && !added.has(item),
  )
}

// hls.js and the browser both name each text track after its playlist entry.
function findTextTrack(
  textTracks: readonly TextTrack[],
  track: SubtitleTrack,
): TextTrack | null {
  return (
    textTracks.find(
      (item) =>
        isSubtitleTextTrack(item) &&
        item.label === track.label &&
        item.language === track.language,
    ) ?? null
  )
}

// Shows the chosen one of the browser's own text tracks, or none, and turns the rest off.
function setTextTrackModes(
  video: HTMLVideoElement,
  track: SubtitleTrack | undefined,
  mode: TextTrackMode,
) {
  const textTracks = playlistTextTracks(video)
  const active = track ? findTextTrack(textTracks, track) : null
  for (const item of textTracks) {
    item.mode = item === active ? mode : 'disabled'
  }
}

function trackIndex(trackId: string | null): number {
  if (!trackId?.startsWith(HLS_SUBTITLE_TRACK_ID_PREFIX)) {
    return -1
  }
  const index = Number(trackId.slice(HLS_SUBTITLE_TRACK_ID_PREFIX.length))
  return Number.isInteger(index) ? index : -1
}

function toSubtitleCue(cue: TextTrackCue): SubtitleCue {
  const text = (cue as TextTrackCue & { text?: string }).text ?? ''
  return {
    start: cue.startTime,
    end: cue.endTime,
    nodes: parseCuePayload(text),
  }
}

// Reads subtitle tracks from the HLS playlist, turns the chosen one on, and reads its cues
// for the overlay. hls.js never draws them itself, except as touch-screen captions.
export function useHlsSubtitles({
  video,
  hls,
  nativeHls,
  tracks,
  activeTrackId,
  showNative,
  airplaying,
  onTracks,
  onSelectTrack,
}: UseHlsSubtitlesOptions): HlsSubtitles {
  const [activeCues, setActiveCues] = React.useState<SubtitleCue[]>([])
  const activeTrack = tracks.find((track) => track.id === activeTrackId)
  const activeIndex = trackIndex(activeTrack?.id ?? null)
  const activeIndexRef = React.useRef(activeIndex)
  activeIndexRef.current = activeIndex
  const showNativeRef = React.useRef(showNative)
  showNativeRef.current = showNative
  const onTracksRef = React.useRef(onTracks)
  onTracksRef.current = onTracks
  const onSelectRef = React.useRef(onSelectTrack)
  onSelectRef.current = onSelectTrack
  // The browser reports a failed track turned off as a change, which is not the viewer's choice.
  const droppedRef = React.useRef(false)
  const trackDropped = React.useCallback(() => {
    droppedRef.current = true
  }, [])

  const chooseBeforeLoad = React.useCallback((instance: Hls) => {
    const index = trackIndex(onTracksRef.current(listHlsJsTracks(instance)))
    instance.subtitleDisplay = showNativeRef.current
    const chosen = instance.allSubtitleTracks[index]
    if (chosen) {
      // hls.js picks this track by its playlist entry once the first variant loads.
      instance.setSubtitleOption(chosen)
    } else {
      // Also stops hls.js turning on a track the playlist marks default.
      instance.subtitleTrack = -1
    }
  }, [])

  // Safari playing the playlist itself lists its tracks as the browser's own text tracks.
  React.useEffect(() => {
    if (!video || !nativeHls) {
      return
    }
    const textTracks = video.textTracks
    const sync = () => onTracksRef.current(listBrowserTracks(video))
    textTracks.addEventListener('addtrack', sync)
    textTracks.addEventListener('removetrack', sync)
    return () => {
      textTracks.removeEventListener('addtrack', sync)
      textTracks.removeEventListener('removetrack', sync)
    }
  }, [video, nativeHls])

  // Turns the chosen track on and the rest off. hls.js loads only the chosen track's cues.
  React.useEffect(() => {
    if (!video || airplaying) {
      return
    }
    if (hls) {
      hls.subtitleDisplay = showNative
      if (hls.subtitleTrack !== activeIndex) {
        hls.subtitleTrack = activeIndex
      }
      return
    }
    if (!nativeHls) {
      return
    }
    const apply = () =>
      setTextTrackModes(video, activeTrack, showNative ? 'showing' : 'hidden')
    apply()
    const textTracks = video.textTracks
    textTracks.addEventListener('addtrack', apply)
    return () => textTracks.removeEventListener('addtrack', apply)
  }, [video, hls, nativeHls, activeTrack, activeIndex, showNative, airplaying])

  // On AirPlay Safari plays the playlist itself and hls.js lets go of the video, so the chosen
  // track, or Off, goes to the Apple TV through the browser's own text tracks. They appear
  // once the Apple TV has read the playlist.
  React.useEffect(() => {
    if (!video || !airplaying) {
      return
    }
    const apply = () => setTextTrackModes(video, activeTrack, 'showing')
    apply()
    const textTracks = video.textTracks
    textTracks.addEventListener('addtrack', apply)
    return () => textTracks.removeEventListener('addtrack', apply)
  }, [video, airplaying, activeTrack])

  // Reads the chosen track's current cues for the overlay, which touch screens do not use.
  React.useEffect(() => {
    if (!video || !activeTrack || showNative || airplaying) {
      setActiveCues([])
      return
    }
    let current: TextTrack | null = null
    const update = () =>
      setActiveCues(
        current?.activeCues
          ? Array.from(current.activeCues, toSubtitleCue)
          : [],
      )
    // hls.js creates the text track once the track starts loading.
    const attach = () => {
      const next = findTextTrack(Array.from(video.textTracks), activeTrack)
      if (next === current) {
        return
      }
      current?.removeEventListener('cuechange', update)
      current = next
      current?.addEventListener('cuechange', update)
      update()
    }
    attach()
    const textTracks = video.textTracks
    textTracks.addEventListener('addtrack', attach)
    return () => {
      textTracks.removeEventListener('addtrack', attach)
      current?.removeEventListener('cuechange', update)
    }
  }, [video, activeTrack, showNative, airplaying])

  // Follows track changes made in the browser's own caption menu on touch screens.
  React.useEffect(() => {
    if (!video || !showNative || airplaying || tracks.length === 0) {
      return
    }
    const textTracks = video.textTracks
    const onChange = () => {
      const showing = tracks.find(
        (track) =>
          findTextTrack(Array.from(video.textTracks), track)?.mode ===
          'showing',
      )
      const dropped = droppedRef.current
      droppedRef.current = false
      if (dropped && !showing) {
        return
      }
      const showingIndex = trackIndex(showing?.id ?? null)
      if (showingIndex !== activeIndexRef.current) {
        onSelectRef.current(showing?.id ?? null)
      }
    }
    textTracks.addEventListener('change', onChange)
    return () => textTracks.removeEventListener('change', onChange)
  }, [video, showNative, airplaying, tracks])

  return { activeCues, chooseBeforeLoad, trackDropped }
}
