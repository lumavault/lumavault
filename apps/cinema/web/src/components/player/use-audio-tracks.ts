import * as React from 'react'
import type { AudioTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import type Hls from 'hls.js'
import type { MediaPlaylist } from 'hls.js'

import {
  AUDIO_LANGUAGE_STORAGE_KEY,
  DEFAULT_AUDIO_FALLBACK_LANGUAGE,
  FOREIGN_AUDIO_SUBTITLE_LANGUAGE,
  MAX_TITLE_AUDIO_CHOICES,
} from './constants'
import { baseLanguage, formatAudioTrackLabels } from './track-labels'

export interface SelectableAudioTrack {
  index: number
  language: string
  label: string
  isDefault: boolean
}

export interface NativeAudioTrack {
  id: string
  kind: string
  label: string
  language: string
  enabled: boolean
}

export interface NativeAudioTrackList extends EventTarget {
  readonly length: number
  [index: number]: NativeAudioTrack
}

interface MediaWithAudioTracks extends HTMLVideoElement {
  audioTracks?: NativeAudioTrackList
}

function enableNativeTrack(list: NativeAudioTrackList, index: number): void {
  for (let i = 0; i < list.length; i += 1) {
    const track = list[i]
    if (track) {
      track.enabled = i === index
    }
  }
}

function readTitleAudioLanguages(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(AUDIO_LANGUAGE_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, string>)
      : {}
  } catch {
    return {}
  }
}

// The audio language the viewer picked for this movie or series, or empty when none.
export function readTitleAudioLanguage(titleKey: string): string {
  if (!titleKey) {
    return ''
  }
  const value = readTitleAudioLanguages()[titleKey]
  return typeof value === 'string' ? baseLanguage(value) : ''
}

export function writeTitleAudioLanguage(
  titleKey: string,
  language: string,
): void {
  const base = baseLanguage(language)
  if (!titleKey || !base) {
    return
  }
  const choices = readTitleAudioLanguages()
  delete choices[titleKey]
  choices[titleKey] = base
  // Keep only the most recent choices so the stored map stays small.
  for (const key of Object.keys(choices).slice(0, -MAX_TITLE_AUDIO_CHOICES)) {
    delete choices[key]
  }
  try {
    window.localStorage.setItem(
      AUDIO_LANGUAGE_STORAGE_KEY,
      JSON.stringify(choices),
    )
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

// The viewer's pick for this title, then its main audio, then the original language, then
// English, then the track the file marks as default, then the first track.
export function pickPreferredTrackIndex(
  tracks: SelectableAudioTrack[],
  titleChoice: string,
  mainAudioLanguage: string,
  originalLanguage: string,
): number | null {
  if (tracks.length === 0) {
    return null
  }
  for (const language of [
    titleChoice,
    baseLanguage(mainAudioLanguage),
    baseLanguage(originalLanguage),
    DEFAULT_AUDIO_FALLBACK_LANGUAGE,
  ]) {
    if (!language) {
      continue
    }
    const matched = tracks.find(
      (track) => baseLanguage(track.language) === language,
    )
    if (matched) {
      return matched.index
    }
  }
  const fallback = tracks.find((track) => track.isDefault)
  if (fallback) {
    return fallback.index
  }
  return tracks[0]!.index
}

// The track that played before a reload, if the new stream lists it in the same place. The saved
// language alone cannot tell a commentary track from the main one.
function findSameTrackIndex(
  tracks: SelectableAudioTrack[],
  last: SelectableAudioTrack | undefined,
): number | undefined {
  return tracks.find(
    (track) =>
      track.index === last?.index &&
      track.language === last.language &&
      track.label === last.label,
  )?.index
}

function matchProtoTrack(
  hlsTrack: MediaPlaylist,
  index: number,
  hlsCount: number,
  protoTracks: AudioTrack[],
): AudioTrack | undefined {
  if (protoTracks.length === hlsCount) {
    return protoTracks[index]
  }
  const byStream = protoTracks.find((t) => t.streamIndex === index)
  if (byStream) {
    return byStream
  }
  const hlsLang = baseLanguage(hlsTrack.lang)
  return protoTracks.find(
    (t) =>
      (hlsLang && baseLanguage(t.language) === hlsLang) ||
      (hlsTrack.name && t.label === hlsTrack.name),
  )
}

function mapHlsTracks(
  hlsTracks: MediaPlaylist[],
  protoTracks: AudioTrack[],
): SelectableAudioTrack[] {
  const prepared = hlsTracks.map((track, index) => {
    const meta = matchProtoTrack(track, index, hlsTracks.length, protoTracks)
    const language = track.lang || meta?.language || ''
    const channels =
      meta?.channels || (track.channels ? Number(track.channels) : 0)
    const label = meta?.label?.trim() || track.name?.trim() || ''
    return {
      index,
      language,
      label,
      channels,
      isDefault: Boolean(track.default || meta?.isDefault),
    }
  })
  const labels = formatAudioTrackLabels(prepared)
  return prepared.map((track, i) => ({
    index: track.index,
    language: track.language,
    label: labels[i]!,
    isDefault: track.isDefault,
  }))
}

function mapNativeTracks(
  audioTracks: NativeAudioTrackList,
  protoTracks: AudioTrack[],
): SelectableAudioTrack[] {
  const prepared: Array<{
    index: number
    language: string
    label: string
    channels: number | undefined
    isDefault: boolean
  }> = []
  for (let i = 0; i < audioTracks.length; i += 1) {
    const track = audioTracks[i]
    if (!track) {
      continue
    }
    const meta =
      protoTracks.length === audioTracks.length ? protoTracks[i] : undefined
    const language = track.language || meta?.language || ''
    prepared.push({
      index: i,
      language,
      label: track.label || meta?.label || '',
      channels: meta?.channels,
      isDefault: Boolean(meta?.isDefault ?? track.enabled),
    })
  }
  const labels = formatAudioTrackLabels(prepared)
  return prepared.map((track, i) => ({
    index: track.index,
    language: track.language,
    label: labels[i]!,
    isDefault: track.isDefault,
  }))
}

export interface UseAudioTracksOptions {
  video: HTMLVideoElement | null
  hls: Hls | null
  protoTracks?: AudioTrack[]
  sourceKey?: string
  // Movie or series the viewer's pick is remembered for; empty remembers nothing.
  titleKey?: string
  // ISO 639-1 code of the title's main audio, empty when nobody has chosen one.
  mainAudioLanguage?: string
  // ISO 639-1 code of the title's original language, empty when unknown.
  originalLanguage?: string
  // The stream plays on an Apple TV, which picks its own track until told which one plays.
  airplaying?: boolean
}

export interface AudioTracksState {
  tracks: SelectableAudioTrack[]
  activeIndex: number
  selectTrack: (index: number) => void
}

// Exposes switchable audio tracks from hls.js or native Safari video.audioTracks and persists language choice.
export function useAudioTracks({
  video,
  hls,
  protoTracks = [],
  sourceKey = '',
  titleKey = '',
  mainAudioLanguage = '',
  originalLanguage = '',
  airplaying = false,
}: UseAudioTracksOptions): AudioTracksState {
  const [tracks, setTracks] = React.useState<SelectableAudioTrack[]>([])
  const [activeIndex, setActiveIndex] = React.useState(0)
  const appliedPreferenceRef = React.useRef(false)
  const protoRef = React.useRef(protoTracks)
  protoRef.current = protoTracks
  const titleRef = React.useRef({
    titleKey,
    mainAudioLanguage,
    originalLanguage,
  })
  titleRef.current = { titleKey, mainAudioLanguage, originalLanguage }
  // Outlives a reload, which empties the list until the new stream's tracks arrive.
  const lastPlayedRef = React.useRef<SelectableAudioTrack | undefined>(
    undefined,
  )
  lastPlayedRef.current =
    tracks.find((track) => track.index === activeIndex) ?? lastPlayedRef.current

  // A reload changes the source first and the hls.js instance after it, and both start over.
  React.useEffect(() => {
    appliedPreferenceRef.current = false
  }, [hls, sourceKey])

  React.useEffect(() => {
    if (!hls) {
      return
    }

    const sync = () => {
      const mapped = mapHlsTracks(hls.audioTracks, protoRef.current)
      if (!appliedPreferenceRef.current && mapped.length > 0) {
        appliedPreferenceRef.current = true
        const preferred =
          findSameTrackIndex(mapped, lastPlayedRef.current) ??
          pickPreferredTrackIndex(
            mapped,
            readTitleAudioLanguage(titleRef.current.titleKey),
            titleRef.current.mainAudioLanguage,
            titleRef.current.originalLanguage,
          )
        if (preferred !== null && preferred !== hls.audioTrack) {
          hls.audioTrack = preferred
        }
      }
      setTracks(mapped)
      setActiveIndex(hls.audioTrack >= 0 ? hls.audioTrack : 0)
    }

    const onSwitched = (_event: unknown, data: { id: number }) => {
      setActiveIndex(data.id)
    }

    // hls.js is loaded lazily, so read its event names from the instance's class.
    const { Events } = hls.constructor as typeof Hls
    hls.on(Events.AUDIO_TRACKS_UPDATED, sync)
    hls.on(Events.AUDIO_TRACK_SWITCHED, onSwitched)
    if (hls.audioTracks.length > 0) {
      sync()
    } else {
      setTracks([])
      setActiveIndex(0)
    }

    return () => {
      hls.off(Events.AUDIO_TRACKS_UPDATED, sync)
      hls.off(Events.AUDIO_TRACK_SWITCHED, onSwitched)
    }
  }, [hls, sourceKey])

  React.useEffect(() => {
    if (hls) {
      return
    }
    const nativeList = video
      ? (video as MediaWithAudioTracks).audioTracks
      : undefined
    if (!nativeList) {
      setTracks([])
      setActiveIndex(0)
      return
    }

    const sync = () => {
      if (nativeList.length < 2) {
        setTracks([])
        setActiveIndex(0)
        return
      }
      const mapped = mapNativeTracks(nativeList, protoRef.current)
      if (!appliedPreferenceRef.current && mapped.length >= 2) {
        appliedPreferenceRef.current = true
        const preferred =
          findSameTrackIndex(mapped, lastPlayedRef.current) ??
          pickPreferredTrackIndex(
            mapped,
            readTitleAudioLanguage(titleRef.current.titleKey),
            titleRef.current.mainAudioLanguage,
            titleRef.current.originalLanguage,
          )
        if (preferred !== null) {
          enableNativeTrack(nativeList, preferred)
        }
      }
      let enabledIndex = 0
      for (let i = 0; i < nativeList.length; i += 1) {
        if (nativeList[i]?.enabled) {
          enabledIndex = i
          break
        }
      }
      setTracks(mapped)
      setActiveIndex(enabledIndex)
    }

    sync()
    if (typeof nativeList.addEventListener !== 'function') {
      return
    }
    nativeList.addEventListener('addtrack', sync)
    nativeList.addEventListener('removetrack', sync)
    nativeList.addEventListener('change', sync)
    return () => {
      nativeList.removeEventListener('addtrack', sync)
      nativeList.removeEventListener('removetrack', sync)
      nativeList.removeEventListener('change', sync)
    }
  }, [video, hls, sourceKey])

  // On AirPlay Safari plays the playlist itself and hls.js lets go of the video, so the track
  // that was playing goes to the Apple TV through the browser's own list, which fills once the
  // Apple TV has read the playlist. hls.js and Safari both name a track after its playlist entry.
  React.useEffect(() => {
    const nativeList = (video as MediaWithAudioTracks | null)?.audioTracks
    if (!hls || !nativeList || !airplaying) {
      return
    }
    const apply = () => {
      const playing = hls.audioTracks[activeIndex]
      const index = Array.from(nativeList).findIndex(
        (track) =>
          track.label === playing?.name && track.language === playing.lang,
      )
      if (index >= 0) {
        enableNativeTrack(nativeList, index)
      }
    }
    apply()
    if (typeof nativeList.addEventListener !== 'function') {
      return
    }
    nativeList.addEventListener('addtrack', apply)
    return () => nativeList.removeEventListener('addtrack', apply)
  }, [video, hls, airplaying, activeIndex])

  const selectTrack = React.useCallback(
    (index: number) => {
      const selected = tracks.find((t) => t.index === index)
      if (selected?.language) {
        writeTitleAudioLanguage(titleRef.current.titleKey, selected.language)
      }
      if (hls) {
        hls.audioTrack = index
        setActiveIndex(index)
        return
      }
      const nativeList = video
        ? (video as MediaWithAudioTracks).audioTracks
        : undefined
      if (nativeList) {
        enableNativeTrack(nativeList, index)
        setActiveIndex(index)
      }
    },
    [hls, tracks, video],
  )

  return { tracks, activeIndex, selectTrack }
}

// The language of the track the player would pick for a title, by the same rule as for a loaded
// stream but from the stored file's tracks, so it is known before any stream has loaded.
export function preferredAudioLanguage(
  protoTracks: readonly AudioTrack[],
  titleKey: string,
  mainAudioLanguage: string,
  originalLanguage: string,
): string {
  const picked = pickPreferredTrackIndex(
    protoTracks.map((track, index) => ({
      index,
      language: track.language,
      label: track.label,
      isDefault: track.isDefault,
    })),
    readTitleAudioLanguage(titleKey),
    mainAudioLanguage,
    originalLanguage,
  )
  return (
    (picked === null ? '' : protoTracks[picked]?.language) || originalLanguage
  )
}

// Audio in a known language other than the one foreign-audio subtitles are shown in.
export function isForeignAudio(language: string): boolean {
  const base = baseLanguage(language)
  return base !== '' && base !== FOREIGN_AUDIO_SUBTITLE_LANGUAGE
}
