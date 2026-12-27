import * as React from 'react'
import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { CastIcon, SkipForwardIcon } from 'lucide-react'
import { toast } from 'sonner'

import { CastButton } from './cast-button'
import { tvQualityTiers } from './cast-media'
import {
  activeFullSubtitles,
  activeTvAudioIndex,
  activeTvSubtitleId,
  chooseTvAudio,
  chooseTvSubtitles,
  toggleTvSubtitles,
  tvAudioTracks,
  tvSubtitleTracks,
  type TvTrack,
} from './cast-tracks'
import { ControlButton } from './control-button'
import { usePlayerShortcuts } from './media-actions'
import type { ProgressReport } from './player'
import { AudioMenu, TransportControls } from './player-controls'
import { PlayerBackButton } from './player-message'
import { QualityMenu } from './quality-menu'
import { effectiveCap } from './quality-prefs'
import { SeekBar } from './seek-bar'
import { SubtitleMenu } from './subtitle-menu'
import {
  castTarget,
  recastTitle,
  setCastTracks,
  useCast,
  useTvPlayback,
  type CastPlaybackRequest,
} from './use-cast'
import { useCastProgress } from './use-cast-progress'

function noActivity() {}

// Takes the video's place while the title plays on a TV, and works as the TV's remote. The Cast
// button opens Chrome's dialog, which stops the cast.
export function CastPanel({
  deviceName,
  heading,
  showHeading,
  castKey,
  onReportProgress,
  onPlayNext,
  titleKey,
  qualityTiers,
  qualityCap,
  onCastPlayback,
  onQualityChange,
}: {
  deviceName: string
  // What is playing, read out as the page's heading.
  heading: string
  // False when the heading names no title.
  showHeading: boolean
  // Names the title on the TV.
  castKey: string
  onReportProgress: (report: ProgressReport) => void
  // Plays the next episode; unset for a movie and for the last episode.
  onPlayNext: (() => void) | undefined
  // Movie or series an audio switch is remembered for; empty remembers nothing.
  titleKey: string
  // Qualities the title has, highest first.
  qualityTiers: readonly QualityTier[]
  // The viewer's quality cap, which the TV's stream was asked for.
  qualityCap: QualityTier
  onCastPlayback: CastPlaybackRequest | undefined
  // Told once the TV plays the title up to a new cap.
  onQualityChange: (cap: QualityTier) => void
}) {
  const tv = useTvPlayback(castKey)
  const { abilities, savingKey } = useCast()
  useCastProgress(tv, onReportProgress, savingKey === castKey)

  const { tracks } = tv
  const audioTracks = React.useMemo(() => tvAudioTracks(tracks), [tracks])
  const subtitleTracks = React.useMemo(() => tvSubtitleTracks(tracks), [tracks])
  // The full subtitle track last shown, which the C key brings back as it does in the browser.
  const lastSubtitlesRef = React.useRef<TvTrack | null>(null)
  lastSubtitlesRef.current =
    activeFullSubtitles(tracks) ?? lastSubtitlesRef.current
  usePlayerShortcuts(
    castTarget,
    noActivity,
    tracks.text.length > 0
      ? () => setCastTracks(toggleTvSubtitles(tracks, lastSubtitlesRef.current))
      : undefined,
  )

  // The TV says when an episode is over, so the next one starts without a timer of this page's,
  // which Chrome slows down in a tab left in the background.
  const onPlayNextRef = React.useRef(onPlayNext)
  onPlayNextRef.current = onPlayNext
  React.useEffect(() => {
    if (tv.ended) {
      onPlayNextRef.current?.()
    }
  }, [tv.ended])

  const tiers = tvQualityTiers(qualityTiers, abilities)
  const [changingQuality, setChangingQuality] = React.useState(false)
  // Loads the title again on the TV at the same position, from a playlist for the new cap.
  const changeQuality = async (cap: QualityTier) => {
    // The menu also reports a click on the choice already made.
    if (cap === effectiveCap(qualityCap, tiers) || changingQuality) {
      return
    }
    setChangingQuality(true)
    const result = await recastTitle(castKey, onCastPlayback, cap, qualityCap)
    setChangingQuality(false)
    if (result === 'loaded') {
      onQualityChange(cap)
    } else if (result !== 'stale') {
      toast.error("Couldn't change the quality")
    }
  }

  return (
    <main className="relative flex h-svh w-full flex-col bg-black">
      <h1 className="sr-only">{heading}</h1>
      <div className="flex items-center justify-between p-4">
        <PlayerBackButton />
        <CastButton />
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <CastIcon aria-hidden className="size-12 text-primary" />
        <p role="status" className="text-xl font-semibold text-balance">
          {tv.ended ? 'Finished on' : 'Playing on'} {deviceName}
        </p>
        {showHeading ? (
          <p className="text-base text-pretty text-white/70">{heading}</p>
        ) : null}
      </div>
      <div className="flex flex-col gap-2 px-6 pb-4">
        <SeekBar
          previewUrl={undefined}
          currentTime={tv.currentTime}
          duration={tv.duration}
          bufferedEnd={0}
          onSeek={castTarget.seekTo}
        />
        <div className="flex items-center gap-1">
          <TransportControls
            target={castTarget}
            playing={tv.loaded && !tv.paused}
            volume={tv.volume}
            muted={tv.muted}
            canPlay={tv.loaded}
            canSetVolume={tv.canControlVolume}
          />
          <div className="flex-1" />
          {onPlayNext ? (
            <ControlButton aria-label="Next episode" onClick={onPlayNext}>
              <SkipForwardIcon className="fill-current" />
            </ControlButton>
          ) : null}
          <SubtitleMenu
            tracks={subtitleTracks}
            activeTrackId={activeTvSubtitleId(tracks)}
            onSelectTrack={(trackId) =>
              setCastTracks(chooseTvSubtitles(tracks, trackId))
            }
          />
          <AudioMenu
            tracks={audioTracks}
            activeIndex={activeTvAudioIndex(tracks)}
            onSelect={(id) => {
              const activeIds = chooseTvAudio(tracks, id, titleKey)
              if (activeIds) setCastTracks(activeIds)
            }}
          />
          <QualityMenu
            quality={{
              tiers,
              cap: qualityCap,
              // The TV does not say which size it plays.
              playing: QualityTier.QUALITY_TIER_UNSPECIFIED,
              // The title is loaded again where the TV is, which needs it loaded now.
              disabled: changingQuality || !tv.loaded,
              onSelect: (cap) => void changeQuality(cap),
            }}
          />
        </div>
      </div>
    </main>
  )
}
