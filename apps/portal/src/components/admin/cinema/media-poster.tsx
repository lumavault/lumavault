// Poster artwork with a gradient and initials fallback, shared by library rows and download jobs.
import * as React from 'react'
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

// Hashing the title keeps each title's fallback colour stable across renders and pages.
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

export type MediaPosterKind = 'movie' | 'series'

export interface MediaPosterProps {
  title: string
  kind: MediaPosterKind
  posterUrl?: string
  /** Image alt text. Leave it empty when the title is already shown beside the poster. */
  alt?: string
  /** Shows only the initials in the fallback, for thumbnails too small for the icon. */
  compact?: boolean
  className?: string
  children?: React.ReactNode
}

export function MediaPoster({
  title,
  kind,
  posterUrl,
  alt = '',
  compact = false,
  className,
  children,
}: MediaPosterProps) {
  const [failedUrl, setFailedUrl] = React.useState<string | null>(null)
  const showImage = Boolean(posterUrl) && failedUrl !== posterUrl
  const Icon = kind === 'series' ? TvIcon : FilmIcon

  return (
    <div
      className={cn(
        'relative aspect-[2/3] shrink-0 overflow-hidden rounded-md border bg-muted/40 select-none',
        className,
      )}
    >
      {showImage ? (
        <img
          src={posterUrl}
          alt={alt}
          loading="lazy"
          className="size-full object-cover"
          onError={() => setFailedUrl(posterUrl ?? null)}
        />
      ) : (
        <div
          aria-hidden="true"
          className={cn(
            'flex size-full flex-col items-center justify-center bg-gradient-to-br text-center',
            compact ? 'p-0.5' : 'gap-1.5 p-2',
            gradientForTitle(title),
          )}
        >
          {compact ? null : (
            <Icon className="size-5 text-muted-foreground/80" />
          )}
          <span
            className={cn(
              'font-semibold tracking-wider text-foreground/75',
              compact ? 'text-[10px]' : 'text-xs',
            )}
          >
            {titleInitials(title)}
          </span>
        </div>
      )}
      {children}
    </div>
  )
}
