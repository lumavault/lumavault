import type { GetPlaybackRequest } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { screen, waitFor } from '@testing-library/react'
import { CAST_SENDER_SCRIPT_URL } from '#/components/player/constants'
import type { ReceiverAbilities } from '#/receiver/messages'
import type { fakeCastSender } from '#test/support/fake-cast-sender'
import { findNativeVideo, renderPlayer } from '#test/support/render-player'
import { expect } from 'vitest'

// The playlist link the server gives for a TV.
export const TV_LINK =
  'http://localhost:4000/cinema/hls/f1/master.m3u8?token=tv'

export const TV_4K: ReceiverAbilities = {
  videoCodecs: ['h264', 'hevc'],
  hdr: true,
  dolbyVision: false,
  maxWidth: 3840,
  maxHeight: 2160,
}

// jsdom decodes no video, so only a request made for a TV names a video codec.
export function isForTv(req: GetPlaybackRequest): boolean {
  return (req.capabilities?.videoCodecs.length ?? 0) > 0
}

// Opens the player on a page where Chrome can cast, and waits for the Cast button. The stand-in
// must be installed and the Cast application ID set.
export async function openPlayerWithCast(
  sender: ReturnType<typeof fakeCastSender>,
  getPlayback: (req: GetPlaybackRequest) => unknown,
  path = '/watch/movie/m1',
) {
  const rendered = renderPlayer(getPlayback, path)
  const video = await findNativeVideo()
  await waitFor(() =>
    expect(
      document.head.querySelector(`script[src="${CAST_SENDER_SCRIPT_URL}"]`),
    ).not.toBeNull(),
  )
  sender.ready()
  await screen.findByRole('button', { name: 'Cast' })
  return { ...rendered, video }
}
