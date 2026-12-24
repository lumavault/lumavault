import type * as React from 'react'
import type { Genre } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Link } from '@tanstack/react-router'
import { TitleArt } from '#/components/title/title-art'

interface TitleHeaderProps {
  title: string
  overview: string
  meta: string[]
  // US age rating, empty when unknown.
  ageRating?: string
  // TMDB vote average from 0 to 10, unset when no one has voted.
  score?: number
  // A genre with an ID links to Browse filtered by it; one without stays plain text.
  genres?: Genre[]
  posterUrl: string
  backdropUrl: string
  backdropFullUrl?: string
  actions: React.ReactNode
  // The title's audio line, under the actions.
  audio: React.ReactNode
}

// Backdrop fading into the page, with the poster beside the title on wide screens.
export function TitleHeader({
  title,
  overview,
  meta,
  ageRating,
  score,
  genres = [],
  posterUrl,
  backdropUrl,
  backdropFullUrl,
  actions,
  audio,
}: TitleHeaderProps) {
  return (
    <section className="relative isolate flex min-h-[32rem] items-end overflow-hidden pt-24 sm:min-h-[38rem]">
      <div className="absolute inset-0 -z-10">
        <TitleArt
          title={title}
          src={backdropUrl || posterUrl}
          fullSrc={backdropUrl ? backdropFullUrl : undefined}
          aspect="fill"
          decorative
        />
        <div className="absolute inset-0 bg-linear-to-r from-scrim/90 via-scrim/50 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 h-3/5 bg-linear-to-t from-background via-background/70 to-transparent" />
      </div>

      <div className="flex w-full items-end gap-8 px-4 pb-10 sm:px-8 sm:pb-14 lg:px-12">
        <TitleArt
          title={title}
          src={posterUrl}
          aspect="poster"
          className="hidden w-44 shrink-0 shadow-2xl shadow-black/50 md:block lg:w-56"
        />
        <div className="flex max-w-2xl flex-col items-start gap-4">
          <h1 className="text-display text-balance">{title}</h1>
          {meta.length > 0 || ageRating || score !== undefined ? (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium text-foreground/75">
              {meta.map((part) => (
                <span key={part}>{part}</span>
              ))}
              {ageRating ? (
                <span className="rounded-sm border border-foreground/40 px-1.5 text-xs">
                  {ageRating}
                </span>
              ) : null}
              {score !== undefined ? (
                <span>
                  <span aria-hidden>★ {score.toFixed(1)}</span>
                  <span className="sr-only">
                    {`TMDB score ${score.toFixed(1)} out of 10`}
                  </span>
                </span>
              ) : null}
            </p>
          ) : null}
          {genres.length > 0 ? (
            <ul className="flex flex-wrap items-center gap-x-2 text-sm text-foreground/75">
              {genres.map((genre, index) => (
                <li key={genre.id || genre.name} className="flex gap-2">
                  {index > 0 ? <span aria-hidden>·</span> : null}
                  {genre.id ? (
                    <Link
                      to="/browse"
                      search={{ genre: genre.id }}
                      className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {genre.name}
                    </Link>
                  ) : (
                    genre.name
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          {overview ? (
            <p className="max-w-prose text-base text-pretty text-foreground/85">
              {overview}
            </p>
          ) : null}
          <div className="mt-1 flex flex-wrap items-center gap-3">
            {actions}
          </div>
          {audio}
        </div>
      </div>
    </section>
  )
}
