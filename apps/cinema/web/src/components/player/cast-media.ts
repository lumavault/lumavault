import { QualityTier } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { HLS_CONTENT_TYPE } from '#/receiver/constants'
import type { ReceiverAbilities } from '#/receiver/messages'

import type { PlaybackCapabilitiesInit } from './capabilities'
import type {
  CastMediaInfo,
  CastMediaSession,
  CastSender,
  CastSession,
  RemotePlayer,
  RemotePlayerController,
} from './cast-sender'
import { CAST_AUDIO_CODECS } from './constants'
import { tierOfSize } from './quality-prefs'

// What the TV has loaded and where it is, as Google's library last heard.
export interface CastMedia {
  // Names the title on the TV, as the page that started it did. Empty when nothing is loaded.
  key: string
  // Seconds into the title.
  currentTime: number
  paused: boolean
  // Nothing is loaded because the TV gave up on the last title with an error.
  failed: boolean
}

export const NO_CAST_MEDIA: CastMedia = {
  key: '',
  currentTime: 0,
  paused: false,
  failed: false,
}

// A title to start on the TV.
export interface CastTitle {
  // The signed HLS playlist link.
  url: string
  title: string
  // The line under the title, such as the episode.
  subtitle?: string
  imageUrl?: string
}

// Google's remote player for the connected TV. Its fields hold the TV's playback state, and the
// controller's calls act on the TV.
export interface CastRemote {
  player: RemotePlayer
  controller: RemotePlayerController
}

// The lower of two quality caps. Unspecified is no cap, and a lower quality has a higher number.
function lowerCap(a: QualityTier, b: QualityTier): QualityTier {
  if (a === QualityTier.QUALITY_TIER_UNSPECIFIED) return b
  if (b === QualityTier.QUALITY_TIER_UNSPECIFIED) return a
  return Math.max(a, b)
}

// What to ask the server for on a TV's behalf, up to the viewer's own quality cap. Null when the
// TV decodes none of the video codecs the library stores.
export function tvCapabilities(
  abilities: ReceiverAbilities,
  viewerCap: QualityTier,
): PlaybackCapabilitiesInit | null {
  if (abilities.videoCodecs.length === 0) return null
  return {
    videoCodecs: abilities.videoCodecs,
    audioCodecs: CAST_AUDIO_CODECS,
    containers: ['hls'],
    maxHeight: abilities.maxHeight,
    hdr: abilities.hdr,
    dolbyVision: abilities.dolbyVision,
    // The server reads no size limit, so the TV's largest picture travels as the quality cap.
    maxQuality: lowerCap(
      viewerCap,
      tierOfSize(abilities.maxWidth, abilities.maxHeight),
    ),
  }
}

// The key the loading page gave the media. Media loaded by anything else has none, and its
// link stands in so it still counts as some other title.
function keyOf(info: CastMediaInfo): string {
  const key = (info.customData as { key?: unknown } | null)?.key
  return typeof key === 'string' ? key : info.contentId
}

// Follows what the connected TV plays and passes every change to onChange. Google's remote
// player keeps the state, including for a cast this page joined rather than started.
export function watchCastMedia(
  sender: CastSender,
  onChange: (media: CastMedia) => void,
): CastRemote {
  const { RemotePlayer, RemotePlayerController, RemotePlayerEventType } =
    sender.framework
  const context = sender.framework.CastContext.getInstance()
  const { IdleReason } = sender.chromeCast.media
  const player = new RemotePlayer()
  const controller = new RemotePlayerController(player)
  let media = NO_CAST_MEDIA
  // The media the TV last had loaded. Google's library keeps writing to the object after the TV
  // drops it, which is where the reason for dropping it shows.
  let last: CastMediaSession | null = null
  controller.addEventListener(RemotePlayerEventType.ANY_CHANGE, () => {
    let next: CastMedia
    if (player.isMediaLoaded && player.mediaInfo) {
      last = context.getCurrentSession()?.getMediaSession() ?? last
      next = {
        key: keyOf(player.mediaInfo),
        currentTime: player.currentTime,
        paused: player.isPaused,
        failed: false,
      }
    } else {
      next = { ...NO_CAST_MEDIA, failed: last?.idleReason === IdleReason.ERROR }
    }
    // One update from the TV changes several fields, each with its own event.
    if (
      next.key === media.key &&
      next.currentTime === media.currentTime &&
      next.paused === media.paused &&
      next.failed === media.failed
    ) {
      return
    }
    media = next
    onChange(media)
  })
  return { player, controller }
}

// Starts a title on the TV at a position in seconds. The key travels with the media, where every
// page connected to the TV can read it. Rejects when the TV refuses the load.
export async function loadOnTv(
  sender: CastSender,
  session: CastSession,
  key: string,
  title: CastTitle,
  startSeconds: number,
): Promise<void> {
  const { media, Image } = sender.chromeCast
  // The receiver marks every load as HLS with fMP4 pieces itself.
  const info = new media.MediaInfo(title.url, HLS_CONTENT_TYPE)
  // Generic metadata is the kind with a line under the title, which carries the episode.
  const metadata = new media.GenericMediaMetadata()
  metadata.title = title.title
  if (title.subtitle) metadata.subtitle = title.subtitle
  if (title.imageUrl) metadata.images = [new Image(title.imageUrl)]
  info.metadata = metadata
  info.customData = { key }
  const request = new media.LoadRequest(info)
  request.currentTime = startSeconds
  await session.loadMedia(request)
}
