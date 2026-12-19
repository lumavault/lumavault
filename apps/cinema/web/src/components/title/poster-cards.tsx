import type * as React from 'react'
import type {
  Movie,
  SeriesSummary,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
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
import { TitleArt } from '#/components/title/title-art'

// Width defaults to the fixed row size; grids pass their own so cards fill a column.
// The action sits over the art's top-right corner, outside the card link so it can be a button.
interface PosterCardProps {
  widthClassName?: string
  action?: React.ReactNode
}

function CardFrame({
  widthClassName,
  action,
  children,
}: PosterCardProps & { widthClassName: string; children: React.ReactNode }) {
  return (
    <div className={`relative ${widthClassName}`}>
      {children}
      {action ? <div className="absolute top-2 right-2">{action}</div> : null}
    </div>
  )
}

// Dims the art of a title whose file was removed.
function artClassName(available: boolean) {
  return available ? ART_HOVER_CLASS : NOT_AVAILABLE_ART_CLASS
}

export function MovieCard({
  movie,
  widthClassName = POSTER_WIDTH_CLASS,
  action,
}: PosterCardProps & { movie: Movie }) {
  // The card opens the movie page; Play starts from there. When the file is gone
  // the page offers requests instead.
  return (
    <CardFrame widthClassName={widthClassName} action={action}>
      <Link
        to="/movie/$movieId"
        params={{ movieId: movie.id }}
        aria-label={
          movie.available ? movie.title : `${movie.title}, not available`
        }
        className={`${CARD_LINK_CLASS} w-full`}
      >
        <TitleArt
          title={movie.title}
          src={movie.posterUrl}
          aspect="poster"
          className={artClassName(movie.available)}
        />
        {movie.available ? null : (
          <NotAvailableLabel className="mt-2 block text-xs" />
        )}
      </Link>
    </CardFrame>
  )
}

export function SeriesCard({
  series,
  widthClassName = POSTER_WIDTH_CLASS,
  action,
}: PosterCardProps & { series: SeriesSummary }) {
  return (
    <CardFrame widthClassName={widthClassName} action={action}>
      <Link
        to="/series/$seriesId"
        params={{ seriesId: series.id }}
        aria-label={
          series.available ? series.title : `${series.title}, not available`
        }
        className={`${CARD_LINK_CLASS} w-full`}
      >
        <TitleArt
          title={series.title}
          src={series.posterUrl}
          aspect="poster"
          className={artClassName(series.available)}
        />
        {series.available ? null : (
          <NotAvailableLabel className="mt-2 block text-xs" />
        )}
      </Link>
    </CardFrame>
  )
}
