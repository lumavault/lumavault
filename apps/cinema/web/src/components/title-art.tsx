import * as React from 'react'
import { cn } from '@lumavault/ui/lib/utils'

const ASPECT_CLASSES = {
  poster: 'aspect-[2/3]',
  backdrop: 'aspect-video',
  still: 'aspect-video',
} as const

export type TitleArtAspect = keyof typeof ASPECT_CLASSES

interface TitleArtProps {
  title: string
  src: string | undefined
  aspect: TitleArtAspect
  className?: string
  children?: React.ReactNode
}

// Picks a stable cool hue per title so fallback cards are told apart at a glance.
function fallbackHue(title: string): number {
  let hash = 0
  for (const char of title) {
    hash = (hash * 31 + char.charCodeAt(0)) | 0
  }
  return 190 + (Math.abs(hash) % 80)
}

// Shows stored art, or the title set in type when art is missing or fails to load.
// Art is empty until the server has copied it from TMDB.
export function TitleArt({
  title,
  src,
  aspect,
  className,
  children,
}: TitleArtProps) {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null)
  const showImage = Boolean(src) && failedSrc !== src

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-md bg-card',
        ASPECT_CLASSES[aspect],
        className,
      )}
    >
      {showImage ? (
        <img
          src={src}
          alt={title}
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(src ?? null)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <div
          role="img"
          aria-label={title}
          className="absolute inset-0 flex items-end p-3"
          style={{
            backgroundImage: `linear-gradient(160deg, oklch(0.3 0.05 ${fallbackHue(title)}), oklch(0.17 0.02 ${fallbackHue(title)}))`,
          }}
        >
          <span
            aria-hidden
            className="line-clamp-3 text-lg leading-tight font-extrabold tracking-tight text-balance text-foreground/90"
          >
            {title}
          </span>
        </div>
      )}
      {children}
    </div>
  )
}
