// The rules for which of a file's videos one player is offered. A player switches only within one
// ladder, since hls.js never changes codec or dynamic range while playing.
import type { ObjectLayout } from '#/data/cinema/object-layout/types.js'
import {
  qualityTier,
  TIERS,
  type QualityTier,
} from '#/services/cinema-library/index.js'

import { dolbyVisionProfile, videoCodecName } from './convert.js'

/** What one player decodes and displays. */
export interface PlayerProfile {
  // Video codec names as PlaybackCapabilities spells them, for example h264.
  videoCodecs: readonly string[]
  hdr: boolean
  dolbyVision: boolean
}

/** The highest tier to play, or null for Auto. */
export type QualityCap = QualityTier | null

/** One stored video of a file. The layout is missing when it could not be read. */
export interface LadderVideo {
  objectId: string
  layout: ObjectLayout | undefined
}

export interface Ladder {
  // The videos the player switches between, highest first.
  videos: LadderVideo[]
  // Every tier the player could be given for this file, whatever the cap, highest first.
  tiers: QualityTier[]
  // The original is Dolby Vision, the player does not decode it, and no copy stands in for it.
  appleDevicesOnly: boolean
}

/** True when the player decodes and displays the video. An unread video counts as unplayable. */
export function playsVideo(
  player: PlayerProfile,
  layout: ObjectLayout | undefined,
): boolean {
  const codec = videoCodecName(layout?.codec)
  if (!layout || !codec || !player.videoCodecs.includes(codec)) {
    return false
  }
  // Every device that decodes Dolby Vision also converts it for a standard-range screen.
  if (dolbyVisionProfile(layout.codec) !== null) {
    return player.dolbyVision
  }
  return isStandardRange(layout) || player.hdr
}

/** The quality tier of a stored video, or null when its size is unknown. */
export function videoTier(
  layout: ObjectLayout | undefined,
): QualityTier | null {
  return layout?.width && layout.height
    ? qualityTier(layout.width, layout.height)
    : null
}

/**
 * Picks the ladder for one player and cap from a file's videos, the original first. The H.264
 * ladder holds the standard-range H.264 videos. The original ladder holds an HDR or non-H.264
 * original and its 4K HEVC copy, and wins at a 4K cap, on Auto when it has two rungs, or when
 * there is no H.264 video. With nothing the player surely plays, it gets the original to try.
 */
export function planLadder(
  videos: readonly LadderVideo[],
  player: PlayerProfile,
  cap: QualityCap,
): Ladder {
  const original = videos.slice(0, 1)
  const playable = videos.filter(({ layout }) => playsVideo(player, layout))
  if (playable.length === 0) {
    return {
      videos: original,
      tiers: tiersOf(original),
      appleDevicesOnly:
        !player.dolbyVision &&
        dolbyVisionProfile(original[0]?.layout?.codec) !== null,
    }
  }
  const h264Ladder = playable.filter(isBrowserSafe)
  // An H.264 original belongs to the H.264 ladder, so its 4K HEVC copy must not displace it.
  // When the player cannot play another original, its 4K copy alone still stands in for it.
  const originalLadder = original.some(isBrowserSafe)
    ? []
    : playable.filter((video) => !isBrowserSafe(video))
  const useOriginal =
    originalLadder.length > 0 &&
    (cap === '4k' ||
      (cap === null && originalLadder.length > 1) ||
      h264Ladder.length === 0)
  return {
    videos: applyCap(useOriginal ? originalLadder : h264Ladder, cap),
    tiers: tiersOf(playable),
    appleDevicesOnly: false,
  }
}

function isStandardRange(layout: ObjectLayout): boolean {
  return (layout.videoRange ?? 'sdr') === 'sdr'
}

function isBrowserSafe({ layout }: LadderVideo): boolean {
  return (
    layout !== undefined &&
    videoCodecName(layout.codec) === 'h264' &&
    isStandardRange(layout)
  )
}

// The videos at or below the cap, highest first, or the smallest when all are above it.
function applyCap(
  videos: readonly LadderVideo[],
  cap: QualityCap,
): LadderVideo[] {
  const sorted = [...videos].sort(
    (a, b) =>
      pixels(b.layout) - pixels(a.layout) ||
      (b.layout?.sizeBytes ?? 0) - (a.layout?.sizeBytes ?? 0),
  )
  if (cap === null) {
    return sorted
  }
  const within = sorted.filter(({ layout }) => {
    const tier = videoTier(layout)
    return tier !== null && TIERS.indexOf(tier) >= TIERS.indexOf(cap)
  })
  return within.length > 0 ? within : sorted.slice(-1)
}

function pixels(layout: ObjectLayout | undefined): number {
  return (layout?.width ?? 0) * (layout?.height ?? 0)
}

function tiersOf(videos: readonly LadderVideo[]): QualityTier[] {
  const held = new Set(videos.map(({ layout }) => videoTier(layout)))
  return TIERS.filter((tier) => held.has(tier))
}
