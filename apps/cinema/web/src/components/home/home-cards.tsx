import type {
  CatalogItem,
  ContinueWatchingItem,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { buttonVariants } from '@lumavault/ui/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@lumavault/ui/components/ui/popover'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import {
  ART_HOVER_CLASS,
  CARD_LINK_CLASS,
  POSTER_WIDTH_CLASS,
} from '#/components/title/card-classes'
import {
  NOT_AVAILABLE_ART_CLASS,
  NotAvailableLabel,
} from '#/components/title/not-available'
import { PlayLink, type PlayTarget } from '#/components/title/play-link'
import { MovieCard, SeriesCard } from '#/components/title/poster-cards'
import { ProgressBar } from '#/components/title/progress-bar'
import { TitleArt } from '#/components/title/title-art'
import type { BrowseTab } from '#/lib/browse'
import { episodeCode } from '#/lib/format'
import { ChevronRightIcon, PlayIcon } from 'lucide-react'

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

// Landscape card that opens a popover on click with Play and Go to series/movie links.
// A title whose file was removed shows dimmed and opens its title page directly.
export function ContinueCard({ entry }: { entry: ContinueWatchingItem }) {
  const details = continueDetails(entry)
  if (!details) {
    return null
  }

  const widthClassName = 'w-64 sm:w-72 2xl:w-80'
  const cardBody = (
    <>
      <TitleArt
        title={details.title}
        src={details.artUrl}
        aspect="backdrop"
        className={
          details.available ? ART_HOVER_CLASS : NOT_AVAILABLE_ART_CLASS
        }
      >
        <ProgressBar
          progress={entry.progress}
          className="absolute inset-x-0 bottom-0"
        />
      </TitleArt>
      <div className="mt-2 flex flex-col px-0.5">
        <span className="truncate text-sm font-semibold">{details.title}</span>
        {details.subtitle ? (
          <span className="truncate text-xs text-muted-foreground">
            {details.subtitle}
          </span>
        ) : null}
        {details.available ? null : <NotAvailableLabel className="text-xs" />}
      </div>
    </>
  )

  if (!details.available) {
    return (
      <Link
        {...details.page}
        aria-label={`${details.title}${details.subtitle ? `, ${details.subtitle}` : ''}, not available`}
        className={`${CARD_LINK_CLASS} ${widthClassName}`}
      >
        {cardBody}
      </Link>
    )
  }

  return (
    <Popover>
      <PopoverTrigger
        aria-label={details.label}
        className={cn(
          CARD_LINK_CLASS,
          widthClassName,
          'cursor-pointer text-left',
        )}
      >
        {cardBody}
      </PopoverTrigger>
      <PopoverContent
        aria-label={details.label}
        side="bottom"
        sideOffset={8}
        className={cn(widthClassName, 'flex-row items-center gap-2 p-2.5')}
      >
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
      </PopoverContent>
    </Popover>
  )
}
