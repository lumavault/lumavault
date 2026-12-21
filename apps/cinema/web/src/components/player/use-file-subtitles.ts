// MP4 file playback only: a file has no playlist, so its subtitles come from GetPlayback's
// signed WebVTT links. LUM-495 removes file playback and deletes this file together with
// use-native-subtitles.ts, parseWebVtt and activeCuesAt in webvtt.ts, and the subtitle label
// cleaning in track-labels.ts.
import * as React from 'react'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

import { subtitleTrackLabels } from './track-labels'
import {
  useNativeSubtitles,
  type NativeSubtitleTrack,
  type VttFetchResult,
} from './use-native-subtitles'
import { activeCuesAt, parseWebVtt, type SubtitleCue } from './webvtt'

export interface FileSubtitles {
  activeCues: readonly SubtitleCue[]
  nativeTracks: readonly NativeSubtitleTrack[]
}

interface UseFileSubtitlesOptions {
  enabled: boolean
  // GetPlayback's tracks, each with a signed WebVTT link.
  tracks: readonly SubtitleTrack[]
  activeTrackId: string | null
  nativeControls: boolean
  video: HTMLVideoElement | null
  currentTime: number
  // Asks GetPlayback for fresh links without reloading the video.
  onRefreshSubtitles: () => Promise<SubtitleTrack[]>
  onRefreshedTracks: (tracks: SubtitleTrack[]) => void
  onSelectTrack: (trackId: string | null) => void
}

function trackCacheKey(track: Pick<SubtitleTrack, 'id' | 'url'>): string {
  return `${track.id}\0${track.url}`
}

function hasTrackExpired(track: SubtitleTrack): boolean {
  if (!track.expiresAt) {
    return false
  }
  return timestampDate(track.expiresAt).getTime() <= Date.now()
}

// The file's tracks as the menu lists them, with raw labels cleaned the way playlists name them.
export function fileTrackChoices(
  tracks: readonly SubtitleTrack[],
): SubtitleTrack[] {
  const labels = subtitleTrackLabels(tracks)
  return tracks.map((track) => ({
    ...track,
    label: labels.get(track.id) ?? track.label,
  }))
}

// Fetches the chosen track's WebVTT, refreshing expired links once, and draws its cues, or
// mounts every track as a browser caption track on touch screens.
export function useFileSubtitles({
  enabled,
  tracks,
  activeTrackId,
  nativeControls,
  video,
  currentTime,
  onRefreshSubtitles,
  onRefreshedTracks,
  onSelectTrack,
}: UseFileSubtitlesOptions): FileSubtitles {
  const activeTrackIdRef = React.useRef(activeTrackId)
  activeTrackIdRef.current = activeTrackId
  const [activeVttText, setActiveVttText] = React.useState<string | null>(null)

  const vttCacheRef = React.useRef(new Map<string, string>())
  const failedKeysRef = React.useRef(new Set<string>())
  const retriedKeysRef = React.useRef(new Set<string>())
  const refreshPromiseRef = React.useRef<Promise<SubtitleTrack[]> | null>(null)
  const onRefreshRef = React.useRef(onRefreshSubtitles)
  onRefreshRef.current = onRefreshSubtitles

  const requestFreshTracks = React.useCallback(async () => {
    if (!refreshPromiseRef.current) {
      refreshPromiseRef.current = onRefreshRef.current().finally(() => {
        refreshPromiseRef.current = null
      })
    }
    return refreshPromiseRef.current
  }, [])

  const fetchTrackVtt = React.useCallback(
    async (
      track: SubtitleTrack,
      signal: AbortSignal,
    ): Promise<VttFetchResult> => {
      const key = trackCacheKey(track)
      const cached = vttCacheRef.current.get(key)
      if (cached !== undefined) {
        return { text: cached, track, refreshedTracks: null }
      }
      if (failedKeysRef.current.has(key)) {
        return { text: null, track, refreshedTracks: null }
      }

      let shouldRetry = false
      try {
        const response = await fetch(track.url, { signal })
        if (response.ok) {
          const text = await response.text()
          vttCacheRef.current.set(key, text)
          return { text, track, refreshedTracks: null }
        }
        shouldRetry = response.status === 401 || hasTrackExpired(track)
      } catch {
        if (signal.aborted) {
          return { text: null, track, refreshedTracks: null }
        }
        shouldRetry = hasTrackExpired(track)
      }

      if (!shouldRetry || retriedKeysRef.current.has(key)) {
        failedKeysRef.current.add(key)
        return { text: null, track, refreshedTracks: null }
      }

      let refreshedTracks: SubtitleTrack[]
      try {
        refreshedTracks = await requestFreshTracks()
      } catch {
        failedKeysRef.current.add(key)
        return { text: null, track, refreshedTracks: null }
      }
      if (signal.aborted) {
        return { text: null, track, refreshedTracks: null }
      }

      const freshTrack = refreshedTracks.find((item) => item.id === track.id)
      if (!freshTrack) {
        return { text: null, track: null, refreshedTracks }
      }
      const freshKey = trackCacheKey(freshTrack)
      retriedKeysRef.current.add(freshKey)

      const freshCached = vttCacheRef.current.get(freshKey)
      if (freshCached !== undefined) {
        return { text: freshCached, track: freshTrack, refreshedTracks }
      }

      try {
        const retryResponse = await fetch(freshTrack.url, { signal })
        if (retryResponse.ok) {
          const text = await retryResponse.text()
          vttCacheRef.current.set(freshKey, text)
          return { text, track: freshTrack, refreshedTracks }
        }
      } catch {
        if (signal.aborted) {
          return { text: null, track: freshTrack, refreshedTracks }
        }
      }

      failedKeysRef.current.add(freshKey)
      return { text: null, track: freshTrack, refreshedTracks }
    },
    [requestFreshTracks],
  )

  const activeTrack = React.useMemo(
    () =>
      enabled
        ? (tracks.find((track) => track.id === activeTrackId) ?? null)
        : null,
    [enabled, tracks, activeTrackId],
  )

  React.useEffect(() => {
    if (nativeControls || !activeTrack) {
      setActiveVttText(null)
      return
    }
    const key = trackCacheKey(activeTrack)
    const cached = vttCacheRef.current.get(key)
    if (cached !== undefined) {
      setActiveVttText(cached)
      return
    }
    if (failedKeysRef.current.has(key)) {
      setActiveVttText(null)
      return
    }

    setActiveVttText(null)
    const controller = new AbortController()
    void fetchTrackVtt(activeTrack, controller.signal).then((result) => {
      if (controller.signal.aborted) {
        return
      }
      if (result.text !== null) {
        setActiveVttText(result.text)
      }
      if (result.refreshedTracks) {
        onRefreshedTracks(result.refreshedTracks)
      }
    })
    return () => controller.abort()
  }, [nativeControls, activeTrack, fetchTrackVtt, onRefreshedTracks])

  const parsedCues = React.useMemo(
    () => (activeVttText ? parseWebVtt(activeVttText) : []),
    [activeVttText],
  )
  const activeCues = React.useMemo(
    () => (nativeControls ? [] : activeCuesAt(parsedCues, currentTime)),
    [nativeControls, parsedCues, currentTime],
  )

  const nativeSource = React.useMemo(
    () => (enabled ? tracks : []),
    [enabled, tracks],
  )
  const nativeTracks = useNativeSubtitles({
    enabled: enabled && nativeControls,
    tracks: nativeSource,
    tracksKey: nativeSource.map(trackCacheKey).join('\n'),
    video,
    activeTrackIdRef,
    fetchTrackVtt,
    onRefreshedTracks,
    onSelectTrack,
  })

  return { activeCues, nativeTracks }
}
