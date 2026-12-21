// MP4 file playback only: LUM-495 deletes this file with file playback.
import * as React from 'react'
import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

import { subtitleTrackLabel, subtitleTrackLabels } from './track-labels'

export interface NativeSubtitleTrack {
  id: string
  src: string
  srcLang?: string
  label: string
  isDefault: boolean
}

export interface VttFetchResult {
  text: string | null
  track: SubtitleTrack | null
  refreshedTracks: SubtitleTrack[] | null
}

interface UseNativeSubtitlesOptions {
  enabled: boolean
  tracks: readonly SubtitleTrack[]
  tracksKey: string
  video: HTMLVideoElement | null
  activeTrackIdRef: React.RefObject<string | null>
  fetchTrackVtt: (
    track: SubtitleTrack,
    signal: AbortSignal,
  ) => Promise<VttFetchResult>
  onRefreshedTracks: (tracks: SubtitleTrack[]) => void
  onSelectTrack: (trackId: string | null) => void
}

function getShowingNativeTrackId(
  video: HTMLVideoElement,
  nativeTracks: readonly NativeSubtitleTrack[],
): string | null {
  const textTracks = video.textTracks
  const trackElements = video.querySelectorAll('track')
  for (let i = 0; i < textTracks.length; i += 1) {
    const textTrack = textTracks[i]
    if (textTrack?.mode !== 'showing') {
      continue
    }
    for (const element of trackElements) {
      if (element.track === textTrack) {
        const id = element.dataset.trackId
        if (id && nativeTracks.some((track) => track.id === id)) {
          return id
        }
      }
    }
    const byIndex = nativeTracks[i]
    if (byIndex && (!textTrack.label || textTrack.label === byIndex.label)) {
      return byIndex.id
    }
    const byMeta = nativeTracks.find(
      (track) =>
        track.label === textTrack.label &&
        (track.srcLang === textTrack.language || !textTrack.language),
    )
    if (byMeta) {
      return byMeta.id
    }
  }
  return null
}

// Loads WebVTT tracks into same-origin blob URLs for touch native controls and mirrors track switches.
export function useNativeSubtitles({
  enabled,
  tracks,
  tracksKey,
  video,
  activeTrackIdRef,
  fetchTrackVtt,
  onRefreshedTracks,
  onSelectTrack,
}: UseNativeSubtitlesOptions): readonly NativeSubtitleTrack[] {
  const [nativeTracks, setNativeTracks] = React.useState<NativeSubtitleTrack[]>(
    [],
  )
  const onSelectRef = React.useRef(onSelectTrack)
  onSelectRef.current = onSelectTrack

  React.useEffect(() => {
    if (!enabled || tracks.length === 0) {
      setNativeTracks([])
      return
    }

    const controller = new AbortController()
    const createdUrls: string[] = []

    void Promise.all(
      tracks.map((track) => fetchTrackVtt(track, controller.signal)),
    ).then((results) => {
      if (controller.signal.aborted) {
        return
      }
      const refreshed = results.find(
        (item) => item.refreshedTracks,
      )?.refreshedTracks
      if (refreshed) {
        onRefreshedTracks(refreshed)
        return
      }

      const preferredId = activeTrackIdRef.current
      const labels = subtitleTrackLabels(tracks)
      const built: NativeSubtitleTrack[] = []
      for (const result of results) {
        if (result.text === null || !result.track) {
          continue
        }
        const blobUrl = URL.createObjectURL(
          new Blob([result.text], { type: 'text/vtt' }),
        )
        createdUrls.push(blobUrl)
        built.push({
          id: result.track.id,
          src: blobUrl,
          srcLang: result.track.language || undefined,
          label:
            labels.get(result.track.id) ?? subtitleTrackLabel(result.track),
          isDefault: result.track.id === preferredId,
        })
      }
      setNativeTracks(built)
    })

    return () => {
      controller.abort()
      for (const url of createdUrls) {
        URL.revokeObjectURL(url)
      }
    }
  }, [
    enabled,
    tracks,
    tracksKey,
    activeTrackIdRef,
    fetchTrackVtt,
    onRefreshedTracks,
  ])

  React.useEffect(() => {
    if (!enabled || !video || nativeTracks.length === 0) {
      return
    }
    const textTracks = video.textTracks
    if (!textTracks) {
      return
    }

    const expectedId = activeTrackIdRef.current
    const trackElements = video.querySelectorAll('track')
    for (const element of trackElements) {
      const id = element.dataset.trackId
      if (element.track && id) {
        element.track.mode = id === expectedId ? 'showing' : 'disabled'
      }
    }

    if (typeof textTracks.addEventListener !== 'function') {
      return
    }
    const onChange = () => {
      const nextId = getShowingNativeTrackId(video, nativeTracks)
      if (nextId === activeTrackIdRef.current) {
        return
      }
      onSelectRef.current(nextId)
    }

    textTracks.addEventListener('change', onChange)
    return () => textTracks.removeEventListener('change', onChange)
  }, [enabled, video, nativeTracks, activeTrackIdRef])

  return nativeTracks
}
