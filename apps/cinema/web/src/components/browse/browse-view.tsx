import * as React from 'react'
import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { useQuery } from '@lumavault/ui/rpc'
import { useNavigate } from '@tanstack/react-router'
import { BrowseControls } from '#/components/browse/browse-controls'
import { PersonChip } from '#/components/browse/person-chip'
import {
  BrowseGrid,
  GridSkeleton,
  useBrowseTitles,
} from '#/components/browse/title-grid'
import { isPersonId, type BrowseSearch } from '#/lib/browse'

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

  // A failed genre list leaves the genre unchecked but still lets the list load, as before.
  const genreChecked =
    !search.genre || (!genresQuery.isPending && !genreUnknown)
  // The person is checked by the list call itself: the first page echoes them for the chip.
  // The parser drops a malformed ID, but the first render can still carry the raw URL value.
  const personValid = !search.person || isPersonId(search.person)
  const result = useBrowseTitles(search, genreChecked && personValid)
  const person = result.data?.pages[0]?.person
  // A malformed ID never reaches the list call; it is dropped like an unknown person.
  const personUnknown =
    Boolean(search.person) && (!personValid || (result.isSuccess && !person))

  // A person the server does not know has nothing credited, so the filter goes rather than showing no titles.
  React.useEffect(() => {
    if (personUnknown) {
      void navigate({
        search: (prev) => ({ ...prev, person: undefined }),
        replace: true,
      })
    }
  }, [personUnknown, navigate])

  // Hold the grid until the genre and person are known to be real, so a bad one never shows an empty page.
  const checkingFilters =
    (Boolean(search.genre) && (genresQuery.isPending || genreUnknown)) ||
    personUnknown

  return (
    <div className="px-4 pt-24 pb-16 sm:px-8 lg:px-12">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-bold tracking-tight">
          {headingFor(search)}
        </h1>
        <BrowseControls search={search} genres={genres} />
      </div>
      {person ? (
        <div className="mb-6">
          <PersonChip person={person} />
        </div>
      ) : null}
      {checkingFilters ? (
        <GridSkeleton />
      ) : (
        <BrowseGrid
          key={JSON.stringify(search)}
          search={search}
          result={result}
        />
      )}
    </div>
  )
}
