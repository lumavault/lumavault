import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import {
  GetPlaybackFileResponseSchema,
  GetPlaybackResponseSchema,
  PlaybackSourceSchema,
  ReportProgressResponseSchema,
  SubtitleTrackSchema,
  type AudioTrack,
  type Episode,
  type GetPlaybackRequest,
  type Movie,
  type PlaybackSource,
  type QualityTier,
  type ReportProgressRequest,
  type SeriesSummary,
  type SubtitleTrack,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { screen, waitFor } from '@testing-library/react'
import { renderCinema } from '#test/support/render-cinema'
import { expect, vi } from 'vitest'

const HOUR_MS = 60 * 60 * 1000

export function makeSubtitleTrack(
  options: {
    id?: string
    language?: string
    label?: string
    isDefault?: boolean
    isForced?: boolean
    url?: string
    expiresInMs?: number
  } = {},
): SubtitleTrack {
  const id = options.id ?? 'sub-1'
  return create(SubtitleTrackSchema, {
    id,
    language: options.language ?? 'en',
    label: options.label ?? '',
    isDefault: options.isDefault ?? false,
    isForced: options.isForced ?? false,
    url: options.url ?? `http://localhost:8080/v1/objects/${id}/stream?token=s`,
    expiresAt: timestampFromDate(
      new Date(Date.now() + (options.expiresInMs ?? 6 * HOUR_MS)),
    ),
  })
}

// A library HLS master link, as GetPlayback returns it.
export function hlsSource(
  url = 'http://localhost:4000/cinema/hls/f1/master.m3u8?token=a',
  expiresInMs = 6 * HOUR_MS,
) {
  return create(PlaybackSourceSchema, {
    url,
    mimeType: 'application/vnd.apple.mpegurl',
    expiresAt: timestampFromDate(new Date(Date.now() + expiresInMs)),
  })
}

export function playbackResponse(
  options: {
    url?: string
    sources?: PlaybackSource[]
    airplaySource?: PlaybackSource
    audioTracks?: AudioTrack[]
    mainAudioLanguage?: string
    originalLanguage?: string
    expiresInMs?: number
    resumeMs?: bigint
    movie?: Movie
    series?: SeriesSummary
    episode?: Episode
    nextEpisode?: Episode
    subtitles?: Array<MessageInitShape<typeof SubtitleTrackSchema>>
    mediaFileId?: string
    qualityTiers?: QualityTier[]
    progressUrl?: string
  } = {},
) {
  const { url, sources, expiresInMs, resumeMs, ...rest } = options
  return create(GetPlaybackResponseSchema, {
    sources: sources ?? [
      {
        url: url ?? 'http://localhost:8080/v1/objects/o1/stream?token=a',
        mimeType: 'application/vnd.apple.mpegurl',
        expiresAt: timestampFromDate(
          new Date(Date.now() + (expiresInMs ?? 6 * HOUR_MS)),
        ),
      },
    ],
    resumePositionMs: resumeMs ?? 0n,
    ...rest,
  })
}

// Opens the player against fake GetPlayback, GetPlaybackFile, and ReportProgress handlers.
export function renderPlayer(
  getPlayback: (req: GetPlaybackRequest) => unknown,
  initialPath = '/watch/movie/m1',
  getPlaybackFile: () => string = () => '',
) {
  const reports: ReportProgressRequest[] = []
  const getPlaybackSpy = vi.fn(getPlayback)
  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      getPlayback: getPlaybackSpy as never,
      getPlaybackFile: () =>
        create(GetPlaybackFileResponseSchema, {
          mediaFileId: getPlaybackFile(),
        }),
      reportProgress: (req) => {
        reports.push(req)
        return create(ReportProgressResponseSchema, {})
      },
    },
  })
  return { ...rendered, reports, getPlayback: getPlaybackSpy }
}

export async function findVideo() {
  const main = await screen.findByRole('main')
  await waitFor(() => expect(main.querySelector('video')).not.toBeNull())
  return main.querySelector('video')!
}

// The video once it plays its HLS link natively, which waits for hls.js to load and decline.
export async function findNativeVideo() {
  const video = await findVideo()
  await waitFor(() => expect(video).toHaveAttribute('src'))
  return video
}
