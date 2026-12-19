import * as React from 'react'
import type {
  CatalogItem,
  ContinueWatchingItem,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import { PlayLink } from '#/components/title/play-link'
import { TitleArt } from '#/components/title/title-art'
import {
  PLAY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS,
} from '#/components/title/title-buttons'
import { formatRuntime } from '#/lib/format'
import { usePrefersReducedMotion } from '#/lib/motion'
import { InfoIcon, PlayIcon } from 'lucide-react'

const ROTATE_MS = 8000

interface HeroCarouselProps {
  heroes: CatalogItem[]
  continueWatching: ContinueWatchingItem[]
}

interface HeroDetails {
  id: string
  title: string
  overview: string
  meta: string[]
  backdropUrl: string
  // Empty when the title has no backdrop and backdropUrl falls back to the poster.
  backdropFullUrl: string
}

function heroDetails(hero: CatalogItem): HeroDetails | null {
  switch (hero.item.case) {
    case 'movie': {
      const movie = hero.item.value
      return {
        id: movie.id,
        title: movie.title,
        overview: movie.overview,
        meta: [
          movie.releaseYear ? String(movie.releaseYear) : '',
          formatRuntime(movie.runtimeMinutes),
        ].filter(Boolean),
        backdropUrl: movie.backdropUrl || movie.posterUrl,
        backdropFullUrl: movie.backdropUrl ? movie.backdropFullUrl : '',
      }
    }
    case 'series': {
      const series = hero.item.value
      const episodes = series.totalEpisodeCount
      return {
        id: series.id,
        title: series.title,
        overview: series.overview,
        meta: [
          series.firstAirYear ? String(series.firstAirYear) : '',
          episodes ? `${episodes} episode${episodes === 1 ? '' : 's'}` : '',
        ].filter(Boolean),
        backdropUrl: series.backdropUrl || series.posterUrl,
        backdropFullUrl: series.backdropUrl ? series.backdropFullUrl : '',
      }
    }
    default:
      return null
  }
}

// The episode of this series the viewer is part way through, if any. One that is not available
// is left out, so Play opens the series page instead.
function resumeEpisodeId(
  seriesId: string,
  continueWatching: ContinueWatchingItem[],
): string | undefined {
  for (const entry of continueWatching) {
    if (
      entry.item.case === 'episode' &&
      entry.item.value.seriesId === seriesId
    ) {
      const episode = entry.item.value.episode
      return episode?.available ? episode.id : undefined
    }
  }
  return undefined
}

function HeroActions({
  hero,
  continueWatching,
}: {
  hero: CatalogItem
  continueWatching: ContinueWatchingItem[]
}) {
  const play = (
    <>
      <PlayIcon className="size-4 fill-current" />
      Play
    </>
  )
  const moreInfo = (
    <>
      <InfoIcon className="size-4" />
      More Info
    </>
  )

  if (hero.item.case === 'movie') {
    const movieId = hero.item.value.id
    return (
      <>
        <PlayLink
          playable={{ case: 'movieId', value: movieId }}
          className={PLAY_BUTTON_CLASS}
        >
          {play}
        </PlayLink>
        <Link
          to="/movie/$movieId"
          params={{ movieId }}
          className={SECONDARY_BUTTON_CLASS}
        >
          {moreInfo}
        </Link>
      </>
    )
  }

  if (hero.item.case === 'series') {
    const seriesId = hero.item.value.id
    const episodeId = resumeEpisodeId(seriesId, continueWatching)
    return (
      <>
        {episodeId ? (
          <PlayLink
            playable={{ case: 'episodeId', value: episodeId }}
            className={PLAY_BUTTON_CLASS}
          >
            {play}
          </PlayLink>
        ) : (
          <Link
            to="/series/$seriesId"
            params={{ seriesId }}
            className={PLAY_BUTTON_CLASS}
          >
            {play}
          </Link>
        )}
        <Link
          to="/series/$seriesId"
          params={{ seriesId }}
          className={SECONDARY_BUTTON_CLASS}
        >
          {moreInfo}
        </Link>
      </>
    )
  }

  return null
}

// Rotates through featured titles. Pauses while pointed at or focused, and never
// rotates on its own when the viewer asks for reduced motion.
export function HeroCarousel({ heroes, continueWatching }: HeroCarouselProps) {
  const slides = heroes.flatMap((hero) => {
    const details = heroDetails(hero)
    return details ? [{ hero, details }] : []
  })
  const count = slides.length
  const [index, setIndex] = React.useState(0)
  const [hovered, setHovered] = React.useState(false)
  const [focused, setFocused] = React.useState(false)
  const reducedMotion = usePrefersReducedMotion()
  const active = slides[Math.min(index, count - 1)]
  const activeId = active?.details.id
  // Full-size backdrops load only for slides shown so far, not all of them at once.
  const [shownIds, setShownIds] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  )

  React.useEffect(() => {
    if (activeId) {
      setShownIds((ids) =>
        ids.has(activeId) ? ids : new Set(ids).add(activeId),
      )
    }
  }, [activeId])

  React.useEffect(() => {
    if (count < 2 || hovered || focused || reducedMotion) {
      return
    }
    const timer = window.setTimeout(
      () => setIndex((current) => (current + 1) % count),
      ROTATE_MS,
    )
    return () => window.clearTimeout(timer)
  }, [index, count, hovered, focused, reducedMotion])

  if (!active) {
    return null
  }

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured"
      className="relative h-[75svh] max-h-[56rem] min-h-[30rem] w-full overflow-hidden"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(false)
        }
      }}
    >
      {slides.map(({ details }) => (
        <div
          key={details.id}
          aria-hidden
          data-active={details.id === active.details.id}
          className="absolute inset-0 opacity-0 transition-opacity duration-1000 ease-out data-[active=true]:opacity-100 motion-reduce:transition-none"
        >
          <TitleArt
            title={details.title}
            src={details.backdropUrl}
            fullSrc={
              shownIds.has(details.id) ? details.backdropFullUrl : undefined
            }
            aspect="fill"
            decorative
          />
        </div>
      ))}
      <div className="absolute inset-0 bg-linear-to-r from-scrim/90 via-scrim/45 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-2/5 bg-linear-to-t from-background via-background/60 to-transparent" />

      <div className="absolute inset-x-0 bottom-0 flex flex-col items-start gap-4 px-4 pb-10 sm:flex-row sm:items-end sm:justify-between sm:gap-6 sm:px-8 sm:pb-20 lg:px-12">
        <div
          key={active.details.id}
          aria-roledescription="slide"
          className="flex max-w-xl flex-col items-start gap-4 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-700"
        >
          <h2 className="text-display text-balance">{active.details.title}</h2>
          {active.details.meta.length > 0 ? (
            <p className="flex gap-3 text-sm font-medium text-foreground/75">
              {active.details.meta.map((part) => (
                <span key={part}>{part}</span>
              ))}
            </p>
          ) : null}
          {active.details.overview ? (
            <p className="line-clamp-2 max-w-prose text-base text-pretty text-foreground/85 sm:line-clamp-3">
              {active.details.overview}
            </p>
          ) : null}
          <div className="mt-1 flex flex-wrap gap-3">
            <HeroActions
              hero={active.hero}
              continueWatching={continueWatching}
            />
          </div>
        </div>

        {count > 1 ? (
          <div className="-ml-1 flex shrink-0 items-center sm:ml-0">
            {slides.map(({ details }, slideIndex) => {
              const isActive = details.id === active.details.id
              return (
                <button
                  key={details.id}
                  type="button"
                  aria-label={`Show ${details.title}`}
                  aria-current={isActive || undefined}
                  onClick={() => setIndex(slideIndex)}
                  className="group/dot flex h-8 items-center px-1 focus-visible:outline-none"
                >
                  <span
                    className={cn(
                      'block h-1 rounded-full transition-all duration-300 group-focus-visible/dot:ring-2 group-focus-visible/dot:ring-ring group-focus-visible/dot:ring-offset-2 group-focus-visible/dot:ring-offset-background motion-reduce:transition-none',
                      isActive
                        ? 'w-7 bg-primary'
                        : 'w-3 bg-foreground/35 group-hover/dot:bg-foreground/70',
                    )}
                  />
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
    </section>
  )
}
