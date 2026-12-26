import * as React from 'react'
import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

import {
  activePreference,
  findSameTrack,
  loadSubtitlePreference,
  resolveForcedFallbackTrack,
  resolveInitialSelection,
  resolveRegularTrack,
  saveSubtitlePreference,
  withEnabled,
  withPick,
  type SubtitlePreference,
  type SubtitleSelection,
} from './subtitle-prefs'

export interface SubtitlesController {
  tracks: readonly SubtitleTrack[]
  activeTrackId: string | null
  selectTrack: (trackId: string | null) => void
  toggle: () => void
  // Takes the tracks of a newly loaded stream and returns the one to show.
  replaceTracks: (nextTracks: SubtitleTrack[]) => string | null
  // Reads the remembered choice again and shows subtitles by it, for when something other than
  // this player changed it: the cast panel, while the title played on a TV.
  reloadPreference: () => void
}

interface UseSubtitlesOptions {
  // The audio playing is in a known language other than English.
  foreignAudio: boolean
}

const NO_SELECTION: SubtitleSelection = {
  activeTrackId: null,
  regularEnabled: false,
  lastRegularTrackId: null,
}

function browserLanguage(): string | undefined {
  return typeof navigator !== 'undefined' ? navigator.language : undefined
}

// The same track in a new stream's list, so a refresh or a move to another stream keeps it.
function carryTrackId(
  trackId: string | null,
  previous: readonly SubtitleTrack[],
  next: readonly SubtitleTrack[],
): string | null {
  const track = previous.find((item) => item.id === trackId)
  return track ? (findSameTrack(track, next)?.id ?? null) : null
}

// Picks subtitles by the viewer's remembered choice and keeps the choice as streams change.
export function useSubtitles({
  foreignAudio,
}: UseSubtitlesOptions): SubtitlesController {
  const [tracks, setTracks] = React.useState<SubtitleTrack[]>([])
  const tracksRef = React.useRef(tracks)
  const prefRef = React.useRef<SubtitlePreference | null>(null)
  if (prefRef.current === null) {
    prefRef.current = loadSubtitlePreference()
  }

  const foreignAudioRef = React.useRef(foreignAudio)
  foreignAudioRef.current = foreignAudio

  const [selection, setSelectionState] =
    React.useState<SubtitleSelection>(NO_SELECTION)
  const selectionRef = React.useRef(selection)
  const setSelection = React.useCallback((next: SubtitleSelection) => {
    selectionRef.current = next
    setSelectionState(next)
  }, [])

  const persistPreference = React.useCallback((next: SubtitlePreference) => {
    prefRef.current = next
    saveSubtitlePreference(next)
  }, [])

  const replaceTracks = React.useCallback(
    (nextTracks: SubtitleTrack[]) => {
      const previous = tracksRef.current
      const current = selectionRef.current
      tracksRef.current = nextTracks
      setTracks(nextTracks)
      const carried = carryTrackId(current.activeTrackId, previous, nextTracks)
      // A first list, or one without the playing track, is picked like a new title.
      const keep =
        previous.length > 0 && (current.activeTrackId === null || carried)
      const next = keep
        ? {
            ...current,
            activeTrackId: carried,
            lastRegularTrackId: carryTrackId(
              current.lastRegularTrackId,
              previous,
              nextTracks,
            ),
          }
        : resolveInitialSelection(
            nextTracks,
            activePreference(
              prefRef.current ?? loadSubtitlePreference(),
              foreignAudioRef.current,
            ),
            browserLanguage(),
          )
      setSelection(next)
      return next.activeTrackId
    },
    [setSelection],
  )

  const reloadPreference = React.useCallback(() => {
    const stored = loadSubtitlePreference()
    // An unchanged choice keeps the very track the viewer picked.
    if (JSON.stringify(stored) === JSON.stringify(prefRef.current)) {
      return
    }
    prefRef.current = stored
    setSelection(
      resolveInitialSelection(
        tracksRef.current,
        activePreference(stored, foreignAudioRef.current),
        browserLanguage(),
      ),
    )
  }, [setSelection])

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
  }, [foreignAudio, tracks, setSelection])

  const selectTrack = React.useCallback(
    (trackId: string | null) => {
      const currentPref = prefRef.current ?? loadSubtitlePreference()
      const current = selectionRef.current
      if (!trackId) {
        persistPreference(withPick(currentPref, null, foreignAudioRef.current))
        setSelection({ ...current, activeTrackId: null, regularEnabled: false })
        return
      }
      const track = tracks.find((item) => item.id === trackId)
      if (!track) {
        return
      }
      persistPreference(withPick(currentPref, track, foreignAudioRef.current))
      if (track.isForced) {
        setSelection({
          ...current,
          activeTrackId: track.id,
          regularEnabled: false,
        })
        return
      }
      setSelection({
        activeTrackId: track.id,
        regularEnabled: true,
        lastRegularTrackId: track.id,
      })
    },
    [tracks, persistPreference, setSelection],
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
  }, [tracks, persistPreference, setSelection])

  return {
    tracks,
    activeTrackId: selection.activeTrackId,
    selectTrack,
    toggle,
    replaceTracks,
    reloadPreference,
  }
}
