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
import { PlayLink } from '#/components/title/play-link'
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
  if (!action) {
    return children
  }
  return (
    <div className={`relative ${widthClassName}`}>
      {children}
      <div className="absolute top-2 right-2">{action}</div>
    </div>
  )
}

export function MovieCard({
  movie,
  widthClassName = POSTER_WIDTH_CLASS,
  action,
}: PosterCardProps & { movie: Movie }) {
  const wrapped = Boolean(action)
  return (
    <CardFrame widthClassName={widthClassName} action={action}>
      <PlayLink
        playable={{ case: 'movieId', value: movie.id }}
        aria-label={`Play ${movie.title}`}
        className={`${CARD_LINK_CLASS} ${wrapped ? 'w-full' : widthClassName}`}
      >
        <TitleArt
          title={movie.title}
          src={movie.posterUrl}
          aspect="poster"
          className={ART_HOVER_CLASS}
        />
      </PlayLink>
    </CardFrame>
  )
}

export function SeriesCard({
  series,
  widthClassName = POSTER_WIDTH_CLASS,
  action,
}: PosterCardProps & { series: SeriesSummary }) {
  const wrapped = Boolean(action)
  return (
    <CardFrame widthClassName={widthClassName} action={action}>
      <Link
        to="/series/$seriesId"
        params={{ seriesId: series.id }}
        aria-label={series.title}
        className={`${CARD_LINK_CLASS} ${wrapped ? 'w-full' : widthClassName}`}
      >
        <TitleArt
          title={series.title}
          src={series.posterUrl}
          aspect="poster"
          className={ART_HOVER_CLASS}
        />
      </Link>
    </CardFrame>
  )
}
