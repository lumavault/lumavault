import * as React from 'react'
import type {
  CatalogItem,
  ContinueWatchingItem,
  Movie,
  SeriesSummary,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { buttonVariants } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import {
  NOT_AVAILABLE_ART_CLASS,
  NotAvailableLabel,
} from '#/components/title/not-available'
import { PlayLink, type PlayTarget } from '#/components/title/play-link'
import { ProgressBar } from '#/components/title/progress-bar'
import { TitleArt } from '#/components/title/title-art'
import type { BrowseTab } from '#/lib/browse'
import { episodeCode } from '#/lib/format'
import { ChevronRightIcon, PlayIcon } from 'lucide-react'

const CARD_LINK_CLASS =
  'group/card block rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const ART_HOVER_CLASS =
  'transition-[filter] duration-200 group-hover/card:brightness-115 motion-reduce:transition-none'

const POSTER_WIDTH_CLASS = 'w-36 sm:w-40 2xl:w-50'

// Width defaults to the fixed row size; grids pass their own so cards fill a column.
interface PosterCardProps {
  widthClassName?: string
}

export function MovieCard({
  movie,
  widthClassName = POSTER_WIDTH_CLASS,
}: PosterCardProps & { movie: Movie }) {
  return (
    <PlayLink
      playable={{ case: 'movieId', value: movie.id }}
      aria-label={`Play ${movie.title}`}
      className={`${CARD_LINK_CLASS} ${widthClassName}`}
    >
      <TitleArt
        title={movie.title}
        src={movie.posterUrl}
        aspect="poster"
        className={ART_HOVER_CLASS}
      />
    </PlayLink>
  )
}

export function SeriesCard({
  series,
  widthClassName = POSTER_WIDTH_CLASS,
}: PosterCardProps & { series: SeriesSummary }) {
  return (
    <Link
      to="/series/$seriesId"
      params={{ seriesId: series.id }}
      aria-label={series.title}
      className={`${CARD_LINK_CLASS} ${widthClassName}`}
    >
      <TitleArt
        title={series.title}
        src={series.posterUrl}
        aspect="poster"
        className={ART_HOVER_CLASS}
      />
    </Link>
  )
}

export function CatalogCard({ item }: { item: CatalogItem }) {
  switch (item.item.case) {
    case 'movie':
      return <MovieCard movie={item.item.value} />
    case 'series':
      return <SeriesCard series={item.item.value} />
    default:
      return null
  }
}

export function SeeAllCard({ tab }: { tab: BrowseTab }) {
  return (
    <Link
      to="/browse"
      search={{ tab }}
      aria-label={`See all ${tab}`}
      className={`${CARD_LINK_CLASS} ${POSTER_WIDTH_CLASS}`}
    >
      <div className="flex aspect-[2/3] items-center justify-center gap-1 rounded-md border border-border bg-card/60 text-sm font-semibold text-foreground/80 transition-colors group-hover/card:bg-card group-hover/card:text-foreground motion-reduce:transition-none">
        See all
        <ChevronRightIcon className="size-4" />
      </div>
    </Link>
  )
}

interface ContinueDetails {
  title: string
  subtitle: string
  artUrl: string
  label: string
  playable: PlayTarget
  available: boolean
  pageAction: string
  page:
    | { to: '/movie/$movieId'; params: { movieId: string } }
    | { to: '/series/$seriesId'; params: { seriesId: string } }
}

function continueDetails(entry: ContinueWatchingItem): ContinueDetails | null {
  switch (entry.item.case) {
    case 'movie': {
      const movie = entry.item.value
      return {
        title: movie.title,
        subtitle: '',
        artUrl: movie.backdropUrl || movie.posterUrl,
        label: movie.title,
        playable: { case: 'movieId', value: movie.id },
        available: movie.available,
        pageAction: 'Go to movie',
        page: { to: '/movie/$movieId', params: { movieId: movie.id } },
      }
    }
    case 'episode': {
      const { seriesId, seriesTitle, seriesBackdropUrl, episode } =
        entry.item.value
      if (!episode) {
        return null
      }
      const code = episodeCode(episode.seasonNumber, episode.episodeNumber)
      return {
        title: seriesTitle,
        subtitle: episode.title ? `${code}: ${episode.title}` : code,
        artUrl: episode.stillUrl || seriesBackdropUrl,
        label: `${seriesTitle}, ${code}`,
        playable: { case: 'episodeId', value: episode.id },
        available: episode.available,
        pageAction: 'Go to series',
        page: { to: '/series/$seriesId', params: { seriesId } },
      }
    }
    default:
      return null
  }
}

interface ContinueCardProps {
  entry: ContinueWatchingItem
  expanded?: boolean
  onToggle?: () => void
  onCollapse?: () => void
}

// Landscape card that expands on click to offer Play or Go to series/movie.
// A title whose file was removed shows dimmed and opens its title page directly.
export function ContinueCard({
  entry,
  expanded = false,
  onToggle,
  onCollapse,
}: ContinueCardProps) {
  const details = continueDetails(entry)
  const cardRef = React.useRef<HTMLDivElement>(null)
  const triggerRef = React.useRef<HTMLButtonElement>(null)

  React.useEffect(() => {
    if (!expanded || !onCollapse) {
      return
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (!cardRef.current?.contains(event.target as Node)) {
        onCollapse()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [expanded, onCollapse])

  if (!details) {
    return null
  }

  const widthClassName = 'w-64 sm:w-72 2xl:w-80'

  if (!details.available) {
    return (
      <Link
        {...details.page}
        aria-label={`${details.title}${details.subtitle ? `, ${details.subtitle}` : ''}, not available`}
        className={`${CARD_LINK_CLASS} ${widthClassName}`}
      >
        <TitleArt
          title={details.title}
          src={details.artUrl}
          aspect="backdrop"
          className={NOT_AVAILABLE_ART_CLASS}
        >
          <ProgressBar
            progress={entry.progress}
            className="absolute inset-x-0 bottom-0"
          />
        </TitleArt>
        <div className="mt-2 flex flex-col px-0.5">
          <span className="truncate text-sm font-semibold">
            {details.title}
          </span>
          {details.subtitle ? (
            <span className="truncate text-xs text-muted-foreground">
              {details.subtitle}
            </span>
          ) : null}
          <NotAvailableLabel className="text-xs" />
        </div>
      </Link>
    )
  }

  return (
    <div
      ref={cardRef}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          event.stopPropagation()
          onCollapse?.()
          triggerRef.current?.focus()
        }
      }}
      className={cn(
        widthClassName,
        'rounded-lg transition-[background-color,box-shadow] duration-200 motion-reduce:transition-none',
        expanded && 'bg-card shadow-lg ring-1 ring-border',
      )}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={expanded}
        aria-label={details.label}
        onClick={onToggle}
        className={cn(CARD_LINK_CLASS, 'w-full cursor-pointer text-left')}
      >
        <TitleArt
          title={details.title}
          src={details.artUrl}
          aspect="backdrop"
          className={cn(ART_HOVER_CLASS, expanded && 'rounded-b-none')}
        >
          <ProgressBar
            progress={entry.progress}
            className="absolute inset-x-0 bottom-0"
          />
        </TitleArt>
        <div
          className={cn(
            'flex flex-col transition-[padding] duration-200 motion-reduce:transition-none',
            expanded ? 'px-2.5 pt-2 pb-1' : 'px-0.5 pt-2',
          )}
        >
          <span className="truncate text-sm font-semibold">
            {details.title}
          </span>
          {details.subtitle ? (
            <span className="truncate text-xs text-muted-foreground">
              {details.subtitle}
            </span>
          ) : null}
        </div>
      </button>
      {expanded ? (
        <div className="flex items-center gap-2 px-2.5 pt-1.5 pb-2.5">
          <PlayLink
            playable={details.playable}
            className={buttonVariants({
              size: 'sm',
              className: 'flex-1 gap-1.5 text-xs font-semibold',
            })}
          >
            <PlayIcon className="size-3.5 fill-current" />
            Play
          </PlayLink>
          <Link
            {...details.page}
            className={buttonVariants({
              variant: 'secondary',
              size: 'sm',
              className: 'flex-1 text-xs font-semibold whitespace-nowrap',
            })}
          >
            {details.pageAction}
          </Link>
        </div>
      ) : null}
    </div>
  )
}
