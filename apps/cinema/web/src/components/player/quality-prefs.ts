import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'

import {
  QUALITY_CAP_STORAGE_KEY,
  QUALITY_TIER_LABELS,
  QUALITY_TIER_MIN_SIZES,
} from './constants'

// The highest quality this device plays, for every title. Unspecified means Auto.
export function loadQualityCap(): QualityTier {
  try {
    const cap = Number(window.localStorage.getItem(QUALITY_CAP_STORAGE_KEY))
    return cap in QUALITY_TIER_LABELS
      ? cap
      : QualityTier.QUALITY_TIER_UNSPECIFIED
  } catch {
    return QualityTier.QUALITY_TIER_UNSPECIFIED
  }
}

export function saveQualityCap(cap: QualityTier): void {
  try {
    window.localStorage.setItem(QUALITY_CAP_STORAGE_KEY, String(cap))
  } catch {
    // Ignore storage quota or private-browsing failures.
  }
}

// The menu choice a cap amounts to on a title that may lack its tier: the highest tier the cap
// allows, else the title's smallest. Tiers come highest first, and a higher tier has a lower number.
export function effectiveCap(
  cap: QualityTier,
  tiers: readonly QualityTier[],
): QualityTier {
  if (cap === QualityTier.QUALITY_TIER_UNSPECIFIED) {
    return cap
  }
  return tiers.find((tier) => tier >= cap) ?? tiers.at(-1) ?? cap
}

// The tier a picture size reaches, by width or height, whichever gets there first, since widescreen
// films are shorter than their tier. Unspecified until the size is known.
export function tierOfSize(width: number, height: number): QualityTier {
  if (width === 0 || height === 0) {
    return QualityTier.QUALITY_TIER_UNSPECIFIED
  }
  const reached = QUALITY_TIER_MIN_SIZES.find(
    (min) => width >= min.width || height >= min.height,
  )
  return reached?.tier ?? QualityTier.QUALITY_TIER_480P
}
