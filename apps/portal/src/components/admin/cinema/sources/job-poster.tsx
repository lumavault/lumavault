import type * as React from 'react'
import type { DownloadJob } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { MediaPoster } from '#/components/admin/cinema/media-poster'

interface JobPosterProps {
  job: DownloadJob
  posterUrl?: string
  className?: string
  children?: React.ReactNode
}

export function JobPoster({
  job,
  posterUrl,
  className,
  children,
}: JobPosterProps) {
  return (
    <MediaPoster
      title={job.displayTitle}
      alt={job.displayTitle}
      kind={job.target?.target.case === 'episode' ? 'series' : 'movie'}
      posterUrl={posterUrl}
      className={className}
    >
      {children}
    </MediaPoster>
  )
}
