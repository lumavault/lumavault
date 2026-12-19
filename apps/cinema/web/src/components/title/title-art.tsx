import * as React from 'react'
import { cn } from '@lumavault/ui/lib/utils'

const ASPECT_CLASSES = {
  poster: 'relative aspect-[2/3] rounded-md',
  backdrop: 'relative aspect-video rounded-md',
  fill: 'absolute inset-0',
} as const

export type TitleArtAspect = keyof typeof ASPECT_CLASSES

interface TitleArtProps {
  title: string
  src: string | undefined
  // A sharper copy drawn over src once it has loaded, so the first paint never waits for it.
  fullSrc?: string
  aspect: TitleArtAspect
  // Decorative art sits behind a visible title, so it is hidden from screen readers and the fallback prints no text.
  decorative?: boolean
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
  fullSrc,
  aspect,
  decorative = false,
  className,
  children,
}: TitleArtProps) {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null)
  const [loadedFullSrc, setLoadedFullSrc] = React.useState<string | null>(null)
  const showImage = Boolean(src) && failedSrc !== src
  const hue = fallbackHue(title)

  return (
    <div
      className={cn(
        'overflow-hidden bg-card',
        ASPECT_CLASSES[aspect],
        className,
      )}
    >
      {showImage ? (
        <img
          src={src}
          alt={decorative ? '' : title}
          loading={aspect === 'fill' ? 'eager' : 'lazy'}
          decoding="async"
          onError={() => setFailedSrc(src ?? null)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <div
          role={decorative ? undefined : 'img'}
          aria-label={decorative ? undefined : title}
          aria-hidden={decorative || undefined}
          className="absolute inset-0 flex items-end p-3"
          style={{
            backgroundImage: `linear-gradient(160deg, oklch(0.3 0.05 ${hue}), oklch(0.17 0.02 ${hue}))`,
          }}
        >
          {decorative ? null : (
            <span
              aria-hidden
              className="line-clamp-3 text-lg leading-tight font-extrabold tracking-tight text-balance text-foreground/90"
            >
              {title}
            </span>
          )}
        </div>
      )}
      {showImage && fullSrc ? (
        <img
          src={fullSrc}
          alt=""
          aria-hidden
          decoding="async"
          data-loaded={loadedFullSrc === fullSrc}
          onLoad={() => setLoadedFullSrc(fullSrc)}
          className="absolute inset-0 size-full object-cover opacity-0 transition-opacity duration-500 data-[loaded=true]:opacity-100 motion-reduce:transition-none"
        />
      ) : null}
      {children}
    </div>
  )
}
