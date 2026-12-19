import * as React from 'react'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { useQuery } from '@lumavault/ui/rpc'
import { useNavigate } from '@tanstack/react-router'
import { BrowseControls } from '#/components/browse/browse-controls'
import { BrowseGrid, GridSkeleton } from '#/components/browse/title-grid'
import type { BrowseSearch } from '#/lib/browse'

function headingFor({ q, type }: BrowseSearch): string {
  if (q) return `Results for “${q}”`
  if (type === 'movies') return 'Movies'
  if (type === 'series') return 'Series'
  return 'Browse'
}

// The Browse page: filter controls above one grid of movies and series.
export function BrowseView({ search }: { search: BrowseSearch }) {
  const navigate = useNavigate({ from: '/browse' })
  const genresQuery = useQuery(CinemaService.method.listGenres, {})
  const genres = genresQuery.data?.genres ?? []
  const genreUnknown =
    Boolean(search.genre) &&
    genresQuery.isSuccess &&
    !genres.some((genre) => genre.id === search.genre)

  // A stale or mistyped genre in a link is dropped rather than showing an empty page.
  React.useEffect(() => {
    if (genreUnknown) {
      void navigate({
        search: (prev) => ({ ...prev, genre: undefined }),
        replace: true,
      })
    }
  }, [genreUnknown, navigate])

  // Hold the grid until the genre is known to be real, so a bad one never hits the list call.
  const checkingGenre =
    Boolean(search.genre) && (genresQuery.isPending || genreUnknown)

  return (
    <div className="px-4 pt-24 pb-16 sm:px-8 lg:px-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-bold tracking-tight">
          {headingFor(search)}
        </h1>
        <BrowseControls search={search} genres={genres} />
      </div>
      {checkingGenre ? (
        <GridSkeleton />
      ) : (
        <BrowseGrid key={JSON.stringify(search)} search={search} />
      )}
    </div>
  )
}
