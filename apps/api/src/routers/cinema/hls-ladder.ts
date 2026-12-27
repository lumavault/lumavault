// The rules for which of a file's videos one player is offered. A player switches only within one
// ladder, since hls.js never changes codec or dynamic range while playing.
import type {
  ObjectLayout,
  VideoRangeValue,
} from '#/data/cinema/object-layout/types.js'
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
  // Decodes E-AC-3 or AC-3 audio, so its playlist lists the surround group.
  surround: boolean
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
  layout: Pick<ObjectLayout, 'width' | 'height'> | null | undefined,
): QualityTier | null {
  return layout?.width && layout.height
    ? qualityTier(layout.width, layout.height)
    : null
}

/**
 * Picks the ladder for one player and cap from a file's videos, the original first. The H.264
 * ladder holds the standard-range H.264 videos. The original ladder holds an HDR or non-H.264
 * original and its HEVC copies of the same range. It wins at a 4K cap, at a lower cap when it has
 * a copy of that tier, or when there is no H.264 video. On Auto it wins when it has two rungs. It
 * also wins, on Auto or at a cap the original fits under, while the player plays the original and
 * the largest H.264 copy is still to come. With nothing the player surely plays, it gets the
 * original to try.
 */
export function planLadder(
  videos: readonly LadderVideo[],
  player: PlayerProfile,
  cap: QualityCap,
): Ladder {
  const original = videos.slice(0, 1)
  const playable = videos.filter(({ layout }) => playsVideo(player, layout))
  const h264Ladder = playable.filter(isBrowserSafe)
  const originalLadder = originalLadderOf(original[0], playable)
  if (h264Ladder.length === 0 && originalLadder.length === 0) {
    return {
      videos: original,
      tiers: tiersOf(original),
      appleDevicesOnly:
        !player.dolbyVision &&
        dolbyVisionProfile(original[0]?.layout?.codec) !== null,
    }
  }
  const hasCopyAtCap = originalLadder.some(
    (video) => video !== original[0] && videoTier(video.layout) === cap,
  )
  const awaitsCopy =
    originalLadder[0] === original[0] &&
    !hasLargestH264Copy(original[0], h264Ladder)
  const useOriginal =
    originalLadder.length > 0 &&
    (h264Ladder.length === 0 ||
      cap === '4k' ||
      (cap === null
        ? originalLadder.length > 1 || awaitsCopy
        : hasCopyAtCap || (awaitsCopy && fitsUnder(original[0]?.layout, cap))))
  return {
    videos: applyCap(useOriginal ? originalLadder : h264Ladder, cap),
    tiers: tiersOf([...h264Ladder, ...originalLadder]),
    appleDevicesOnly: false,
  }
}

// The playable videos beside the H.264 ones. An H.264 original belongs to the H.264 ladder, so a
// HEVC copy of it must not displace it. Copies stand in for an original the player cannot play.
function originalLadderOf(
  original: LadderVideo | undefined,
  playable: readonly LadderVideo[],
): LadderVideo[] {
  if (!original || isBrowserSafe(original)) {
    return []
  }
  const ladder = playable.filter((video) => !isBrowserSafe(video))
  const range = videoRange(original.layout ?? ladder[0]?.layout)
  return ladder.filter(({ layout }) => videoRange(layout) === range)
}

// Copies arrive one at a time, so the first ones can be far smaller than the original. The largest
// is at the original's own tier, or one below for a 4K or H.264 original.
function hasLargestH264Copy(
  original: LadderVideo | undefined,
  h264Ladder: readonly LadderVideo[],
): boolean {
  const tier = videoTier(original?.layout)
  if (tier === null) {
    return false
  }
  const startsBelow =
    tier === '4k' || videoCodecName(original?.layout?.codec) === 'h264'
  const largest = TIERS[TIERS.indexOf(tier) + (startsBelow ? 1 : 0)]
  return h264Ladder.some(({ layout }) => videoTier(layout) === largest)
}

function videoRange(layout: ObjectLayout | undefined): VideoRangeValue {
  return layout?.videoRange ?? 'sdr'
}

/** True for a video with no HDR range, or with none recorded. */
export function isStandardRange(layout: ObjectLayout): boolean {
  return videoRange(layout) === 'sdr'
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
  const within = sorted.filter(({ layout }) => fitsUnder(layout, cap))
  return within.length > 0 ? within : sorted.slice(-1)
}

// True when the video's tier is known and no higher than the cap.
function fitsUnder(
  layout: ObjectLayout | undefined,
  cap: QualityTier,
): boolean {
  const tier = videoTier(layout)
  return tier !== null && TIERS.indexOf(tier) >= TIERS.indexOf(cap)
}

function pixels(layout: ObjectLayout | undefined): number {
  return (layout?.width ?? 0) * (layout?.height ?? 0)
}

function tiersOf(videos: readonly LadderVideo[]): QualityTier[] {
  const held = new Set(videos.map(({ layout }) => videoTier(layout)))
  return TIERS.filter((tier) => held.has(tier))
}
