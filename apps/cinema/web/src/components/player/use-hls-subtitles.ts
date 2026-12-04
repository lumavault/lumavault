import * as React from 'react'
import { create } from '@bufbuild/protobuf'
import {
  SubtitleTrackSchema,
  type SubtitleTrack,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type Hls from 'hls.js'

import { HLS_SUBTITLE_TRACK_ID_PREFIX } from './constants'
import { parseCuePayload, type SubtitleCue } from './webvtt'

// One subtitle track named in an HLS playlist, as hls.js or the browser lists it.
interface ListedTrack {
  name: string
  lang: string
  forced: boolean
}

export interface HlsSubtitles {
  // HLS tracks as player tracks. They have no url, since their cues load with the stream.
  tracks: SubtitleTrack[]
  activeCues: SubtitleCue[]
}

interface UseHlsSubtitlesOptions {
  enabled: boolean
  video: HTMLVideoElement | null
  hls: Hls | null
  // True when the browser plays the HLS stream itself, as Safari on iPhone does.
  nativeHls: boolean
  activeTrackId: string | null
  // Touch screens show the chosen track as the browser's own captions.
  showNative: boolean
  onSelectTrack: (trackId: string | null) => void
}

function isSubtitleTextTrack(track: TextTrack): boolean {
  return track.kind === 'subtitles' || track.kind === 'captions'
}

function listHlsJsTracks(hls: Hls): ListedTrack[] {
  return hls.subtitleTracks.map((track) => ({
    name: track.name,
    lang: track.lang ?? '',
    forced: track.forced,
  }))
}

function listBrowserTracks(video: HTMLVideoElement): ListedTrack[] {
  return Array.from(video.textTracks)
    .filter(isSubtitleTextTrack)
    .map((track) => ({
      name: track.label,
      lang: track.language,
      // The browser does not say which of its tracks are forced.
      forced: false,
    }))
}

// hls.js and the browser both name each text track after its playlist entry.
function findTextTrack(
  video: HTMLVideoElement,
  listed: ListedTrack,
): TextTrack | null {
  return (
    Array.from(video.textTracks).find(
      (track) =>
        isSubtitleTextTrack(track) &&
        track.label === listed.name &&
        track.language === listed.lang,
    ) ?? null
  )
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

// Lists the subtitle tracks of the relay's HLS stream, turns the chosen one on, and reads its
// cues as they load, so subtitles show while the title still downloads.
export function useHlsSubtitles({
  enabled,
  video,
  hls,
  nativeHls,
  activeTrackId,
  showNative,
  onSelectTrack,
}: UseHlsSubtitlesOptions): HlsSubtitles {
  const [listed, setListed] = React.useState<ListedTrack[]>([])
  const [activeCues, setActiveCues] = React.useState<SubtitleCue[]>([])
  const activeIndex = enabled ? trackIndex(activeTrackId) : -1
  const activeIndexRef = React.useRef(activeIndex)
  activeIndexRef.current = activeIndex
  const onSelectRef = React.useRef(onSelectTrack)
  onSelectRef.current = onSelectTrack

  React.useEffect(() => {
    if (!enabled || !video || (!hls && !nativeHls)) {
      setListed([])
      return
    }
    if (hls) {
      const { Events } = hls.constructor as typeof Hls
      const sync = () => setListed(listHlsJsTracks(hls))
      sync()
      hls.on(Events.SUBTITLE_TRACKS_UPDATED, sync)
      return () => hls.off(Events.SUBTITLE_TRACKS_UPDATED, sync)
    }
    const textTracks = video.textTracks
    const sync = () => setListed(listBrowserTracks(video))
    sync()
    textTracks.addEventListener('addtrack', sync)
    textTracks.addEventListener('removetrack', sync)
    return () => {
      textTracks.removeEventListener('addtrack', sync)
      textTracks.removeEventListener('removetrack', sync)
    }
  }, [enabled, video, hls, nativeHls])

  // Turns the chosen track on and the rest off. hls.js loads only the chosen track's fragments.
  React.useEffect(() => {
    if (!enabled || !video) {
      return
    }
    if (hls) {
      hls.subtitleDisplay = showNative
      if (hls.subtitleTrack !== activeIndex) {
        hls.subtitleTrack = activeIndex
      }
      return
    }
    listed.forEach((track, index) => {
      const textTrack = findTextTrack(video, track)
      if (textTrack) {
        textTrack.mode =
          index !== activeIndex ? 'disabled' : showNative ? 'showing' : 'hidden'
      }
    })
  }, [enabled, video, hls, listed, activeIndex, showNative])

  // Reads the chosen track's current cues for the overlay, which touch screens do not use.
  React.useEffect(() => {
    const track = listed[activeIndex]
    if (!video || !track || showNative) {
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
    // hls.js may create the text track after the track is chosen.
    const attach = () => {
      const next = findTextTrack(video, track)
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
  }, [video, listed, activeIndex, showNative])

  // Follows track changes made in the browser's own caption menu on touch screens.
  React.useEffect(() => {
    if (!enabled || !video || !showNative || listed.length === 0) {
      return
    }
    const textTracks = video.textTracks
    const onChange = () => {
      const showing = listed.findIndex(
        (track) => findTextTrack(video, track)?.mode === 'showing',
      )
      if (showing !== activeIndexRef.current) {
        onSelectRef.current(
          showing >= 0 ? `${HLS_SUBTITLE_TRACK_ID_PREFIX}${showing}` : null,
        )
      }
    }
    textTracks.addEventListener('change', onChange)
    return () => textTracks.removeEventListener('change', onChange)
  }, [enabled, video, showNative, listed])

  const tracks = React.useMemo(
    () =>
      listed.map((track, index) =>
        create(SubtitleTrackSchema, {
          id: `${HLS_SUBTITLE_TRACK_ID_PREFIX}${index}`,
          language: track.lang,
          label: track.name,
          isForced: track.forced,
        }),
      ),
    [listed],
  )
  return { tracks, activeCues }
}
