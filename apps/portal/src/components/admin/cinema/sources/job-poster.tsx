// Poster artwork thumbnail for download jobs with a styled gradient fallback when art is missing.
import * as React from 'react'
import type { DownloadJob } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { cn } from '@lumavault/ui/lib/utils'
import { FilmIcon, TvIcon } from 'lucide-react'

const FALLBACK_GRADIENTS = [
  'from-rose-500/25 via-orange-500/15 to-background',
  'from-amber-500/25 via-yellow-500/15 to-background',
  'from-emerald-500/25 via-teal-500/15 to-background',
  'from-sky-500/25 via-indigo-500/15 to-background',
  'from-violet-500/25 via-fuchsia-500/15 to-background',
  'from-cyan-500/25 via-blue-500/15 to-background',
] as const

function gradientForTitle(title: string): string {
  let hash = 0
  for (let i = 0; i < title.length; i++) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0
  }
  return FALLBACK_GRADIENTS[Math.abs(hash) % FALLBACK_GRADIENTS.length]!
}

function titleInitials(title: string): string {
  const words = title
    .replace(/\(\d{4}\)/g, '')
    .replace(/\bS\d+E\d+\b/gi, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase()
  return `${words[0]![0]}${words[1]![0]}`.toUpperCase()
}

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
  const [failedUrl, setFailedUrl] = React.useState<string | null>(null)
  const isEpisode = job.target?.target.case === 'episode'
  const showImage = Boolean(posterUrl) && failedUrl !== posterUrl

  return (
    <div
      className={cn(
        'relative aspect-[2/3] overflow-hidden rounded-md border bg-muted/40 select-none',
        className,
      )}
    >
      {showImage ? (
        <img
          src={posterUrl}
          alt={job.displayTitle}
          loading="lazy"
          className="size-full object-cover"
          onError={() => setFailedUrl(posterUrl ?? null)}
        />
      ) : (
        <div
          className={cn(
            'flex size-full flex-col items-center justify-center gap-1.5 bg-gradient-to-br p-2 text-center',
            gradientForTitle(job.displayTitle),
          )}
        >
          {isEpisode ? (
            <TvIcon className="size-5 text-muted-foreground/80" />
          ) : (
            <FilmIcon className="size-5 text-muted-foreground/80" />
          )}
          <span className="text-xs font-semibold tracking-wider text-foreground/75">
            {titleInitials(job.displayTitle)}
          </span>
        </div>
      )}
      {children}
    </div>
  )
}
