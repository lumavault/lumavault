import * as React from 'react'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

import {
  activePreference,
  loadSubtitlePreference,
  resolveForcedFallbackTrack,
  resolveInitialSelection,
  resolveRegularTrack,
  saveSubtitlePreference,
  withEnabled,
  type SubtitlePreference,
  type SubtitleSelection,
} from './subtitle-prefs'
import {
  useNativeSubtitles,
  type NativeSubtitleTrack,
  type VttFetchResult,
} from './use-native-subtitles'
import { activeCuesAt, parseWebVtt, type SubtitleCue } from './webvtt'

export interface SubtitlesController {
  tracks: readonly SubtitleTrack[]
  activeTrackId: string | null
  activeCues: readonly SubtitleCue[]
  nativeTracks: readonly NativeSubtitleTrack[]
  selectTrack: (trackId: string | null) => void
  toggle: () => void
  replaceTracks: (nextTracks: SubtitleTrack[]) => void
}

interface UseSubtitlesOptions {
  initialTracks: SubtitleTrack[]
  nativeControls: boolean
  video: HTMLVideoElement | null
  currentTime: number
  onRefreshSubtitles: () => Promise<SubtitleTrack[]>
  // The audio playing is in a known language other than English.
  foreignAudio: boolean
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

function browserLanguage(): string | undefined {
  return typeof navigator !== 'undefined' ? navigator.language : undefined
}

// Manages subtitle selection, WebVTT fetching with expiry retry, and native touch tracks.
export function useSubtitles({
  initialTracks,
  nativeControls,
  video,
  currentTime,
  onRefreshSubtitles,
  foreignAudio,
}: UseSubtitlesOptions): SubtitlesController {
  const [tracks, setTracks] = React.useState<SubtitleTrack[]>(initialTracks)
  const tracksRef = React.useRef(tracks)
  tracksRef.current = tracks
  const prefRef = React.useRef<SubtitlePreference | null>(null)
  if (prefRef.current === null) {
    prefRef.current = loadSubtitlePreference()
  }

  const foreignAudioRef = React.useRef(foreignAudio)
  foreignAudioRef.current = foreignAudio
  const currentActivePreference = () =>
    activePreference(
      prefRef.current ?? loadSubtitlePreference(),
      foreignAudioRef.current,
    )

  const [selection, setSelection] = React.useState<SubtitleSelection>(() =>
    resolveInitialSelection(
      initialTracks,
      activePreference(prefRef.current!, foreignAudio),
      browserLanguage(),
    ),
  )
  const selectionRef = React.useRef(selection)
  selectionRef.current = selection
  const activeTrackIdRef = React.useRef<string | null>(selection.activeTrackId)
  activeTrackIdRef.current = selection.activeTrackId

  const [activeVttText, setActiveVttText] = React.useState<string | null>(null)

  const vttCacheRef = React.useRef(new Map<string, string>())
  const failedKeysRef = React.useRef(new Set<string>())
  const retriedKeysRef = React.useRef(new Set<string>())
  const refreshPromiseRef = React.useRef<Promise<SubtitleTrack[]> | null>(null)
  const onRefreshRef = React.useRef(onRefreshSubtitles)
  onRefreshRef.current = onRefreshSubtitles

  const persistPreference = React.useCallback((next: SubtitlePreference) => {
    prefRef.current = next
    saveSubtitlePreference(next)
  }, [])

  const replaceTracks = React.useCallback((nextTracks: SubtitleTrack[]) => {
    // Tracks that arrive after the player starts, such as a stream's own, are picked like
    // tracks present from the start.
    const hadNone = tracksRef.current.length === 0
    tracksRef.current = nextTracks
    setTracks(nextTracks)
    setSelection((current) => {
      if (
        (current.activeTrackId === null && !hadNone) ||
        nextTracks.some((track) => track.id === current.activeTrackId)
      ) {
        return {
          ...current,
          lastRegularTrackId:
            current.lastRegularTrackId &&
            nextTracks.some((track) => track.id === current.lastRegularTrackId)
              ? current.lastRegularTrackId
              : null,
        }
      }
      return resolveInitialSelection(
        nextTracks,
        currentActivePreference(),
        browserLanguage(),
      )
    })
  }, [])

  // Switching between English and other audio applies the subtitle choice kept for that kind.
  const appliedForeignAudioRef = React.useRef(foreignAudio)
  React.useEffect(() => {
    if (appliedForeignAudioRef.current === foreignAudio) {
      return
    }
    appliedForeignAudioRef.current = foreignAudio
    setSelection(
      resolveInitialSelection(
        tracks,
        activePreference(
          prefRef.current ?? loadSubtitlePreference(),
          foreignAudio,
        ),
        browserLanguage(),
      ),
    )
  }, [foreignAudio, tracks])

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
    () => tracks.find((track) => track.id === selection.activeTrackId) ?? null,
    [tracks, selection.activeTrackId],
  )

  React.useEffect(() => {
    // Tracks without a url load their cues with the HLS stream instead.
    if (nativeControls || !activeTrack || !activeTrack.url) {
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
        replaceTracks(result.refreshedTracks)
      }
    })
    return () => controller.abort()
  }, [nativeControls, activeTrack, fetchTrackVtt, replaceTracks])

  const parsedCues = React.useMemo(
    () => (activeVttText ? parseWebVtt(activeVttText) : []),
    [activeVttText],
  )
  const activeCues = React.useMemo(
    () => (nativeControls ? [] : activeCuesAt(parsedCues, currentTime)),
    [nativeControls, parsedCues, currentTime],
  )

  const selectTrack = React.useCallback(
    (trackId: string | null) => {
      const currentPref = prefRef.current ?? loadSubtitlePreference()
      if (!trackId) {
        persistPreference(
          withEnabled(
            currentPref,
            false,
            currentPref.language,
            foreignAudioRef.current,
          ),
        )
        setSelection((current) => ({
          ...current,
          activeTrackId: null,
          regularEnabled: false,
        }))
        return
      }
      const track = tracks.find((item) => item.id === trackId)
      if (!track) {
        return
      }
      if (track.isForced) {
        persistPreference(
          withEnabled(
            currentPref,
            false,
            track.language || currentPref.language,
            foreignAudioRef.current,
          ),
        )
        setSelection((current) => ({
          ...current,
          activeTrackId: track.id,
          regularEnabled: false,
        }))
        return
      }
      persistPreference(
        withEnabled(
          currentPref,
          true,
          track.language || currentPref.language,
          foreignAudioRef.current,
        ),
      )
      setSelection({
        activeTrackId: track.id,
        regularEnabled: true,
        lastRegularTrackId: track.id,
      })
    },
    [tracks, persistPreference],
  )

  const toggle = React.useCallback(() => {
    if (tracks.length === 0) {
      return
    }
    const current = selectionRef.current
    const currentPref = prefRef.current ?? loadSubtitlePreference()
    const hasRegular = tracks.some((track) => !track.isForced)
    if (!hasRegular && current.activeTrackId) {
      persistPreference(
        withEnabled(
          currentPref,
          false,
          currentPref.language,
          foreignAudioRef.current,
        ),
      )
      setSelection({
        activeTrackId: null,
        regularEnabled: false,
        lastRegularTrackId: current.lastRegularTrackId,
      })
      return
    }
    if (current.regularEnabled) {
      persistPreference(
        withEnabled(
          currentPref,
          false,
          currentPref.language,
          foreignAudioRef.current,
        ),
      )
      const forced = resolveForcedFallbackTrack(
        tracks,
        activePreference(currentPref, foreignAudioRef.current).language,
        browserLanguage(),
      )
      setSelection({
        activeTrackId: forced?.id ?? null,
        regularEnabled: false,
        lastRegularTrackId: current.lastRegularTrackId,
      })
      return
    }

    const remembered = current.lastRegularTrackId
      ? tracks.find((track) => track.id === current.lastRegularTrackId)
      : undefined
    const picked =
      remembered ??
      resolveRegularTrack(
        tracks,
        activePreference(currentPref, foreignAudioRef.current).language,
      )
    if (!picked) {
      return
    }
    persistPreference(
      withEnabled(
        currentPref,
        true,
        picked.language || currentPref.language,
        foreignAudioRef.current,
      ),
    )
    setSelection({
      activeTrackId: picked.id,
      regularEnabled: true,
      lastRegularTrackId: picked.id,
    })
  }, [tracks, persistPreference])

  const fileTracks = React.useMemo(
    () => tracks.filter((track) => track.url),
    [tracks],
  )
  const tracksKey = fileTracks.map(trackCacheKey).join('\n')
  const nativeTracks = useNativeSubtitles({
    enabled: nativeControls,
    tracks: fileTracks,
    tracksKey,
    video,
    activeTrackIdRef,
    fetchTrackVtt,
    onRefreshedTracks: replaceTracks,
    onSelectTrack: selectTrack,
  })

  return {
    tracks,
    activeTrackId: selection.activeTrackId,
    activeCues,
    nativeTracks,
    selectTrack,
    toggle,
    replaceTracks,
  }
}
