import type * as React from 'react'
import { TitleArt } from '#/components/title/title-art'

interface TitleHeaderProps {
  title: string
  overview: string
  meta: string[]
  posterUrl: string
  backdropUrl: string
  backdropFullUrl?: string
  actions: React.ReactNode
}

// Backdrop fading into the page, with the poster beside the title on wide screens.
export function TitleHeader({
  title,
  overview,
  meta,
  posterUrl,
  backdropUrl,
  backdropFullUrl,
  actions,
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
          {meta.length > 0 ? (
            <p className="flex gap-3 text-sm font-medium text-foreground/75">
              {meta.map((part) => (
                <span key={part}>{part}</span>
              ))}
            </p>
          ) : null}
          {overview ? (
            <p className="max-w-prose text-base text-pretty text-foreground/85">
              {overview}
            </p>
          ) : null}
          <div className="mt-1 flex flex-wrap items-center gap-3">
            {actions}
          </div>
        </div>
      </div>
    </section>
  )
}
