import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import {
  GetPlaybackResponseSchema,
  ReportProgressResponseSchema,
  type Episode,
  type GetPlaybackRequest,
  type Movie,
  type ReportProgressRequest,
  type SeriesSummary,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { screen, waitFor } from '@testing-library/react'
import { renderCinema } from '#test/support/render-cinema'
import { expect, vi } from 'vitest'

const HOUR_MS = 60 * 60 * 1000

export function playbackResponse(
  options: {
    url?: string
    expiresInMs?: number
    resumeMs?: bigint
    movie?: Movie
    series?: SeriesSummary
    episode?: Episode
    nextEpisode?: Episode
  } = {},
) {
  const { url, expiresInMs, resumeMs, ...rest } = options
  return create(GetPlaybackResponseSchema, {
    sources: [
      {
        url: url ?? 'http://localhost:8080/v1/objects/o1/stream?token=a',
        mimeType: 'video/mp4',
        expiresAt: timestampFromDate(
          new Date(Date.now() + (expiresInMs ?? 6 * HOUR_MS)),
        ),
      },
    ],
    resumePositionMs: resumeMs ?? 0n,
    ...rest,
  })
}

// Opens the player against fake GetPlayback and ReportProgress handlers.
export function renderPlayer(
  getPlayback: (req: GetPlaybackRequest) => unknown,
  initialPath = '/watch/movie/m1',
) {
  const reports: ReportProgressRequest[] = []
  const getPlaybackSpy = vi.fn(getPlayback)
  const rendered = renderCinema({
    initialPath,
    cinemaHandlers: {
      getPlayback: getPlaybackSpy as never,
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
