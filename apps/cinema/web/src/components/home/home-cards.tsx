import type {
  CatalogItem,
  ContinueWatchingItem,
  Movie,
  SeriesSummary,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Link } from '@tanstack/react-router'
import { PlayLink, type PlayTarget } from '#/components/title/play-link'
import { ProgressBar } from '#/components/title/progress-bar'
import { TitleArt } from '#/components/title/title-art'
import type { BrowseTab } from '#/lib/browse'
import { episodeCode } from '#/lib/format'
import { ChevronRightIcon } from 'lucide-react'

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
}

function continueDetails(entry: ContinueWatchingItem): ContinueDetails | null {
  switch (entry.item.case) {
    case 'movie': {
      const movie = entry.item.value
      return {
        title: movie.title,
        subtitle: '',
        artUrl: movie.backdropUrl || movie.posterUrl,
        label: `Resume ${movie.title}`,
        playable: { case: 'movieId', value: movie.id },
      }
    }
    case 'episode': {
      const { seriesTitle, seriesBackdropUrl, episode } = entry.item.value
      if (!episode) {
        return null
      }
      const code = episodeCode(episode.seasonNumber, episode.episodeNumber)
      return {
        title: seriesTitle,
        subtitle: episode.title ? `${code}: ${episode.title}` : code,
        artUrl: episode.stillUrl || seriesBackdropUrl,
        label: `Resume ${seriesTitle}, ${code}`,
        playable: { case: 'episodeId', value: episode.id },
      }
    }
    default:
      return null
  }
}

// Landscape card that resumes a movie or episode where the viewer left off.
export function ContinueCard({ entry }: { entry: ContinueWatchingItem }) {
  const details = continueDetails(entry)
  if (!details) {
    return null
  }

  return (
    <PlayLink
      playable={details.playable}
      aria-label={details.label}
      className={`${CARD_LINK_CLASS} w-64 sm:w-72 2xl:w-80`}
    >
      <TitleArt
        title={details.title}
        src={details.artUrl}
        aspect="backdrop"
        className={ART_HOVER_CLASS}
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
      </div>
    </PlayLink>
  )
}
