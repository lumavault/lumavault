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

const displayNames =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'language' })
    : null

export function baseLanguageTag(tag: string | undefined): string {
  if (!tag) {
    return ''
  }
  return tag.trim().toLowerCase().split(/[-_]/)[0] ?? ''
}

function languageName(code: string): string {
  const trimmed = code.trim()
  if (!trimmed) {
    return ''
  }
  if (displayNames) {
    try {
      const name = displayNames.of(trimmed)
      if (name && name.toLowerCase() !== trimmed.toLowerCase()) {
        return name
      }
    } catch {
      // Ignore invalid BCP-47 tags and fall back to the raw tag.
    }
  }
  return trimmed
}

function formatChannels(channels: number | undefined): string {
  if (!channels || channels <= 0) {
    return ''
  }
  if (channels === 1) {
    return 'Mono'
  }
  if (channels === 2) {
    return 'Stereo'
  }
  if (channels === 6) {
    return '5.1'
  }
  if (channels === 8) {
    return '7.1'
  }
  return `${channels}ch`
}

export function formatAudioTrackLabel(
  track: {
    label?: string
    language?: string
    codec?: string
    channels?: number
  },
  index: number,
): string {
  const rawLabel = track.label?.trim() ?? ''
  const rawLang = track.language?.trim() ?? ''
  const langLabel = languageName(rawLang)
  // Treat a label that just repeats the raw language code (such as HLS NAME="tr") as unset
  // so the display name ("Turkish") is shown instead.
  const distinctLabel =
    rawLabel && rawLabel.toLowerCase() !== rawLang.toLowerCase() ? rawLabel : ''
  const base = distinctLabel || langLabel || `Audio ${index + 1}`
  const channelHint = formatChannels(track.channels)
  const codecHint = track.codec?.trim() ? track.codec.trim().toUpperCase() : ''
  const parts = [channelHint, codecHint].filter(
    (part) => part && !base.toLowerCase().includes(part.toLowerCase()),
  )
  return parts.length > 0 ? `${base} (${parts.join(' ')})` : base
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
  return typeof value === 'string' ? baseLanguageTag(value) : ''
}

export function writeTitleAudioLanguage(
  titleKey: string,
  language: string,
): void {
  const base = baseLanguageTag(language)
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

// The viewer's pick for this title, then the original language, then English, then the
// track the file marks as default, then the first track.
export function pickPreferredTrackIndex(
  tracks: SelectableAudioTrack[],
  titleChoice: string,
  originalLanguage: string,
): number | null {
  if (tracks.length === 0) {
    return null
  }
  for (const language of [
    titleChoice,
    baseLanguageTag(originalLanguage),
    DEFAULT_AUDIO_FALLBACK_LANGUAGE,
  ]) {
    if (!language) {
      continue
    }
    const matched = tracks.find(
      (track) => baseLanguageTag(track.language) === language,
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
  const hlsLang = baseLanguageTag(hlsTrack.lang)
  return protoTracks.find(
    (t) =>
      (hlsLang && baseLanguageTag(t.language) === hlsLang) ||
      (hlsTrack.name && t.label === hlsTrack.name),
  )
}

function mapHlsTracks(
  hlsTracks: MediaPlaylist[],
  protoTracks: AudioTrack[],
): SelectableAudioTrack[] {
  return hlsTracks.map((track, index) => {
    const meta = matchProtoTrack(track, index, hlsTracks.length, protoTracks)
    const language = track.lang || meta?.language || ''
    const channels =
      meta?.channels || (track.channels ? Number(track.channels) : 0)
    const codec = meta?.codec || track.audioCodec || ''
    const rawName = track.name?.trim() ?? ''
    const metaLabel = meta?.label?.trim() ?? ''
    const label =
      metaLabel ||
      (rawName && rawName.toLowerCase() !== language.toLowerCase()
        ? rawName
        : '')
    return {
      index,
      language,
      label: formatAudioTrackLabel(
        {
          label,
          language,
          codec,
          channels,
        },
        index,
      ),
      isDefault: Boolean(track.default || meta?.isDefault),
    }
  })
}

function mapNativeTracks(
  audioTracks: NativeAudioTrackList,
  protoTracks: AudioTrack[],
): SelectableAudioTrack[] {
  const mapped: SelectableAudioTrack[] = []
  for (let i = 0; i < audioTracks.length; i += 1) {
    const track = audioTracks[i]
    if (!track) {
      continue
    }
    const meta =
      protoTracks.length === audioTracks.length ? protoTracks[i] : undefined
    const language = track.language || meta?.language || ''
    mapped.push({
      index: i,
      language,
      label: formatAudioTrackLabel(
        {
          label: track.label || meta?.label || '',
          language,
          codec: meta?.codec,
          channels: meta?.channels,
        },
        i,
      ),
      isDefault: Boolean(meta?.isDefault ?? track.enabled),
    })
  }
  return mapped
}

export interface UseAudioTracksOptions {
  video: HTMLVideoElement | null
  hls: Hls | null
  protoTracks?: AudioTrack[]
  sourceKey?: string
  // Movie or series the viewer's pick is remembered for; empty remembers nothing.
  titleKey?: string
  // ISO 639-1 code of the title's original language, empty when unknown.
  originalLanguage?: string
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
  originalLanguage = '',
}: UseAudioTracksOptions): AudioTracksState {
  const [tracks, setTracks] = React.useState<SelectableAudioTrack[]>([])
  const [activeIndex, setActiveIndex] = React.useState(0)
  const appliedPreferenceRef = React.useRef(false)
  const protoRef = React.useRef(protoTracks)
  protoRef.current = protoTracks
  const titleRef = React.useRef({ titleKey, originalLanguage })
  titleRef.current = { titleKey, originalLanguage }

  React.useEffect(() => {
    appliedPreferenceRef.current = false
  }, [sourceKey])

  React.useEffect(() => {
    if (!hls) {
      return
    }

    const sync = () => {
      const mapped = mapHlsTracks(hls.audioTracks, protoRef.current)
      if (!appliedPreferenceRef.current && mapped.length > 0) {
        appliedPreferenceRef.current = true
        const preferred = pickPreferredTrackIndex(
          mapped,
          readTitleAudioLanguage(titleRef.current.titleKey),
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
        const preferred = pickPreferredTrackIndex(
          mapped,
          readTitleAudioLanguage(titleRef.current.titleKey),
          titleRef.current.originalLanguage,
        )
        if (preferred !== null) {
          for (let i = 0; i < nativeList.length; i += 1) {
            const track = nativeList[i]
            if (track) {
              track.enabled = i === preferred
            }
          }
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
        for (let i = 0; i < nativeList.length; i += 1) {
          const track = nativeList[i]
          if (track) {
            track.enabled = i === index
          }
        }
        setActiveIndex(index)
      }
    },
    [hls, tracks, video],
  )

  return { tracks, activeIndex, selectTrack }
}

// The language a file plays when the browser picks the track: the default track's, else the
// first track's, else the title's original language.
export function fileAudioLanguage(
  protoTracks: readonly AudioTrack[],
  originalLanguage: string,
): string {
  const track = protoTracks.find((t) => t.isDefault) ?? protoTracks[0]
  return track?.language || originalLanguage
}

// Audio in a known language other than the one foreign-audio subtitles are shown in.
export function isForeignAudio(language: string): boolean {
  const base = baseLanguageTag(language)
  return base !== '' && base !== FOREIGN_AUDIO_SUBTITLE_LANGUAGE
}
