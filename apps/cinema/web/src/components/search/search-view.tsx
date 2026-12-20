import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { useQuery } from '@lumavault/ui/rpc'
import { Link } from '@tanstack/react-router'
import { GridSkeleton } from '#/components/browse/title-grid'
import { TypeSwitch } from '#/components/browse/type-switch'
import { SearchGrid } from '#/components/search/search-grid'
import { isSearchable, searchKind, type SearchPageSearch } from '#/lib/search'
import { SearchIcon, SearchXIcon } from 'lucide-react'

const PAGE_CLASS = 'px-4 pt-24 pb-16 sm:px-8 lg:px-12'

function SearchResults({
  q,
  type,
}: {
  q: string
  type: SearchPageSearch['type']
}) {
  const result = useQuery(CinemaService.method.searchTitles, {
    query: q,
    kind: searchKind(type),
  })

  if (result.isPending) {
    return <GridSkeleton />
  }
  // A failed refetch keeps the results already shown; only a failed first load replaces them.
  if (result.isLoadingError) {
    return (
      <div className="flex flex-col items-start gap-3 py-12">
        <p>Couldn't search right now.</p>
        <Button variant="secondary" onClick={() => void result.refetch()}>
          Try again
        </Button>
      </div>
    )
  }

  const { items, outsideTitlesMissing, person, moreLibraryTitles } = result.data
  return (
    <div className="flex flex-col gap-6">
      {outsideTitlesMissing ? (
        <p className="text-sm text-muted-foreground">
          Titles outside the library couldn't be loaded.
        </p>
      ) : null}
      {items.length === 0 ? (
        <EmptyState
          className="border-0"
          icon={<SearchXIcon />}
          title={`Nothing matches “${q}”`}
          description="Check the spelling, or try a different title."
        />
      ) : (
        <SearchGrid items={items} />
      )}
      {moreLibraryTitles && person ? (
        <Button
          variant="secondary"
          className="self-start"
          render={
            <Link
              to="/browse"
              search={{ person: person.id, ...(type ? { type } : {}) }}
            />
          }
        >
          See all in Browse
        </Button>
      ) : null}
    </div>
  )
}

// The Search page: the type switch above one grid of library and outside titles, in the server's order.
export function SearchView({ search }: { search: SearchPageSearch }) {
  const { q, type } = search
  if (!isSearchable(q)) {
    return (
      <div className={PAGE_CLASS}>
        <EmptyState
          className="border-0"
          icon={<SearchIcon />}
          title="Search for a movie or series"
        />
      </div>
    )
  }
  return (
    <div className={PAGE_CLASS}>
      <div className="mb-8 flex flex-col items-start gap-5">
        <h1 className="text-3xl font-bold tracking-tight">Results for “{q}”</h1>
        <TypeSwitch to="/search" type={type} />
      </div>
      <SearchResults q={q} type={type} />
    </div>
  )
}
