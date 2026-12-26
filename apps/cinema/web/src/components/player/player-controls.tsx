import * as React from 'react'
import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import { cn } from '@lumavault/ui/lib/utils'
import {
  AirplayIcon,
  AudioLinesIcon,
  GaugeIcon,
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  RotateCwIcon,
  SkipForwardIcon,
  Volume1Icon,
  Volume2Icon,
  VolumeXIcon,
} from 'lucide-react'

import { CastButton } from './cast-button'
import { CONTROLS_HIDE_DELAY_MS, PLAYBACK_RATES } from './constants'
import { ControlButton } from './control-button'
import {
  showAirPlayPicker,
  toggleFullscreen,
  type PlaybackTarget,
} from './media-actions'
import { PlayerBackButton } from './player-message'
import { QualityMenu, type QualityChoice } from './quality-menu'
import { SeekBar } from './seek-bar'
import { SubtitleMenu } from './subtitle-menu'
import type { AudioTracksState, SelectableAudioTrack } from './use-audio-tracks'
import type { MediaState } from './use-media-state'

export interface NowPlaying {
  title: string
  detail?: string
}

// Shows controls on activity and hides them after a quiet spell, unless something holds them open.
export function useControlsVisibility(paused: boolean) {
  const [active, setActive] = React.useState(true)
  const [hovering, setHovering] = React.useState(false)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const timerRef = React.useRef<number | undefined>(undefined)

  const poke = React.useCallback(() => {
    setActive(true)
    window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(
      () => setActive(false),
      CONTROLS_HIDE_DELAY_MS,
    )
  }, [])

  React.useEffect(() => {
    poke()
    return () => window.clearTimeout(timerRef.current)
  }, [poke])

  return {
    visible: active || paused || hovering || menuOpen,
    poke,
    setHovering,
    setMenuOpen,
  }
}

function SkipButton({
  direction,
  target,
  disabled,
}: {
  direction: 1 | -1
  target: PlaybackTarget
  disabled: boolean
}) {
  const Icon = direction === 1 ? RotateCwIcon : RotateCcwIcon
  return (
    <ControlButton
      aria-label={direction === 1 ? 'Forward 10 seconds' : 'Back 10 seconds'}
      disabled={disabled}
      onClick={() => target.seekBy(direction)}
      className="relative"
    >
      <Icon />
      <span className="absolute text-[0.55rem] font-bold">10</span>
    </ControlButton>
  )
}

function VolumeControl({
  target,
  volume,
  muted,
}: {
  target: PlaybackTarget
  volume: number
  muted: boolean
}) {
  const level = muted ? 0 : volume
  const Icon =
    level === 0 ? VolumeXIcon : level < 0.5 ? Volume1Icon : Volume2Icon
  return (
    <div className="group/volume flex items-center">
      <ControlButton
        aria-label={level === 0 ? 'Unmute' : 'Mute'}
        onClick={target.toggleMute}
      >
        <Icon />
      </ControlButton>
      <input
        type="range"
        aria-label="Volume"
        min={0}
        max={1}
        step={0.05}
        value={level}
        onChange={(event) => target.setVolume(Number(event.target.value))}
        className="w-0 accent-primary opacity-0 transition-all group-focus-within/volume:w-24 group-focus-within/volume:opacity-100 group-hover/volume:w-24 group-hover/volume:opacity-100"
      />
    </div>
  )
}

// Play or pause, the two skips and the volume, for the page's own video or for a TV.
export function TransportControls({
  target,
  playing,
  volume,
  muted,
  canPlay = true,
  canSetVolume = true,
}: {
  target: PlaybackTarget
  playing: boolean
  volume: number
  muted: boolean
  // False when there is nothing to play, pause or seek in.
  canPlay?: boolean
  // False for a TV whose volume only its own remote changes.
  canSetVolume?: boolean
}) {
  return (
    <>
      <ControlButton
        aria-label={playing ? 'Pause' : 'Play'}
        disabled={!canPlay}
        onClick={target.togglePlay}
      >
        {playing ? (
          <PauseIcon className="fill-current" />
        ) : (
          <PlayIcon className="fill-current" />
        )}
      </ControlButton>
      <SkipButton direction={-1} target={target} disabled={!canPlay} />
      <SkipButton direction={1} target={target} disabled={!canPlay} />
      {canSetVolume ? (
        <VolumeControl target={target} volume={volume} muted={muted} />
      ) : null}
    </>
  )
}

export function AudioMenu({
  tracks,
  activeIndex,
  onSelect,
  onOpenChange,
  side = 'top',
  align = 'end',
  triggerClassName,
}: {
  tracks: SelectableAudioTrack[]
  activeIndex: number
  onSelect: (index: number) => void
  onOpenChange?: (open: boolean) => void
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  triggerClassName?: string
}) {
  if (tracks.length < 2) {
    return null
  }
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <ControlButton
            aria-label="Audio track"
            className={triggerClassName}
          />
        }
      >
        <AudioLinesIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={align} className="min-w-40">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Audio</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={String(activeIndex)}
            onValueChange={(value) => onSelect(Number(value))}
          >
            {tracks.map((track) => (
              <DropdownMenuRadioItem
                key={track.index}
                value={String(track.index)}
                closeOnClick
              >
                {track.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SpeedMenu({
  video,
  rate,
  onOpenChange,
}: {
  video: HTMLVideoElement
  rate: number
  onOpenChange: (open: boolean) => void
}) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={<ControlButton aria-label="Playback speed" />}
      >
        <GaugeIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="min-w-32">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Speed</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={String(rate)}
            onValueChange={(value) => {
              video.playbackRate = Number(value)
            }}
          >
            {PLAYBACK_RATES.map((option) => (
              <DropdownMenuRadioItem
                key={option}
                value={String(option)}
                closeOnClick
              >
                {option === 1 ? 'Normal' : `${option}x`}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function AirPlayButton({
  video,
  active,
  className,
}: {
  video: HTMLVideoElement
  active: boolean
  className?: string
}) {
  return (
    <ControlButton
      aria-label="AirPlay"
      aria-pressed={active}
      onClick={() => showAirPlayPicker(video)}
      className={cn(active && 'text-primary hover:text-primary', className)}
    >
      <AirplayIcon />
    </ControlButton>
  )
}

interface PlayerControlsProps {
  video: HTMLVideoElement
  // Acts on the video above.
  target: PlaybackTarget
  state: MediaState
  // HLS master for seek bar frame previews; none means no previews.
  previewUrl: string | undefined
  audioTracks: AudioTracksState
  nowPlaying: NowPlaying | undefined
  visible: boolean
  onHoverChange: (hovering: boolean) => void
  onMenuOpenChange: (open: boolean) => void
  onPlayNext: (() => void) | undefined
  subtitleTracks: readonly SubtitleTrack[]
  activeSubtitleTrackId: string | null
  onSelectSubtitleTrack: (trackId: string | null) => void
  quality: QualityChoice
}

// Netflix-style overlay: Back on top, scrubber and buttons along the bottom, fading when idle.
export function PlayerControls({
  video,
  target,
  state,
  previewUrl,
  audioTracks,
  nowPlaying,
  visible,
  onHoverChange,
  onMenuOpenChange,
  onPlayNext,
  subtitleTracks,
  activeSubtitleTrackId,
  onSelectSubtitleTrack,
  quality,
}: PlayerControlsProps) {
  const playing = !state.paused && !state.ended
  return (
    <div
      data-visible={visible}
      className={cn(
        'pointer-events-none absolute inset-0 flex flex-col justify-between transition-opacity duration-300',
        visible ? 'opacity-100' : 'opacity-0',
      )}
    >
      <div
        className={cn(
          'flex items-center bg-gradient-to-b from-black/70 to-transparent p-4',
          visible && 'pointer-events-auto',
        )}
      >
        <PlayerBackButton />
      </div>
      <div
        className={cn(
          'flex flex-col gap-2 bg-gradient-to-t from-black/85 via-black/50 to-transparent px-6 pt-16 pb-4',
          visible && 'pointer-events-auto',
        )}
        onPointerEnter={() => onHoverChange(true)}
        onPointerLeave={() => onHoverChange(false)}
      >
        <SeekBar
          previewUrl={previewUrl}
          currentTime={state.currentTime}
          duration={state.duration}
          bufferedEnd={state.bufferedEnd}
          onSeek={target.seekTo}
        />
        <div className="flex items-center gap-1">
          <TransportControls
            target={target}
            playing={playing}
            volume={state.volume}
            muted={state.muted}
          />
          <p className="min-w-0 flex-1 truncate px-4 text-center text-base">
            {nowPlaying ? (
              <>
                <span className="font-semibold">{nowPlaying.title}</span>
                {nowPlaying.detail ? (
                  <span className="ml-3 text-white/70">
                    {nowPlaying.detail}
                  </span>
                ) : null}
              </>
            ) : null}
          </p>
          {onPlayNext ? (
            <ControlButton aria-label="Next episode" onClick={onPlayNext}>
              <SkipForwardIcon className="fill-current" />
            </ControlButton>
          ) : null}
          <SubtitleMenu
            tracks={subtitleTracks}
            activeTrackId={activeSubtitleTrackId}
            onSelectTrack={onSelectSubtitleTrack}
            onOpenChange={onMenuOpenChange}
          />
          <AudioMenu
            tracks={audioTracks.tracks}
            activeIndex={audioTracks.activeIndex}
            onSelect={audioTracks.selectTrack}
            onOpenChange={onMenuOpenChange}
          />
          <SpeedMenu
            video={video}
            rate={state.rate}
            onOpenChange={onMenuOpenChange}
          />
          <QualityMenu quality={quality} onOpenChange={onMenuOpenChange} />
          {state.airplayAvailable ? (
            <AirPlayButton video={video} active={state.airplaying} />
          ) : null}
          <CastButton />
          <ControlButton
            aria-label={state.fullscreen ? 'Exit full screen' : 'Full screen'}
            onClick={toggleFullscreen}
          >
            {state.fullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
          </ControlButton>
        </div>
      </div>
    </div>
  )
}
