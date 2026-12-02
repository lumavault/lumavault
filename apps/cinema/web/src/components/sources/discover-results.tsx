import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useDebouncedSearch } from '@lumavault/ui/hooks/use-debounced-search'
import { useQuery } from '@lumavault/ui/rpc'
import { DiscoverCard } from '#/components/sources/discover-card'
import { CompassIcon, SearchIcon, SearchXIcon } from 'lucide-react'

const GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-x-3 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] sm:gap-x-4'

// A page-wide field, separate from the top bar's library search.
export function DiscoverSearchField({
  query,
  onQueryChange,
}: {
  query: string
  onQueryChange: (query: string) => void
}) {
  const search = useDebouncedSearch(query, onQueryChange)
  return (
    <form
      role="search"
      className="flex h-12 w-full max-w-2xl items-center gap-3 rounded-md border border-foreground/30 bg-card/60 px-4 focus-within:border-foreground/70"
      onSubmit={(event) => {
        event.preventDefault()
        search.submit()
      }}
    >
      <SearchIcon aria-hidden className="size-5 shrink-0 text-foreground/70" />
      <input
        type="search"
        value={search.draft}
        onChange={(event) => search.setDraft(event.target.value)}
        // The field is the whole point of an empty Discovery page.
        autoFocus={query === ''}
        placeholder="Movies and series"
        aria-label="Search all titles"
        className="w-full bg-transparent text-base outline-none placeholder:text-foreground/50"
      />
    </form>
  )
}

export function DiscoverResults({ query }: { query: string }) {
  const result = useQuery(
    CinemaService.method.searchCatalog,
    { query },
    { enabled: query !== '' },
  )

  if (query === '') {
    return (
      <EmptyState
        className="border-0"
        icon={<CompassIcon />}
        title="Find something new"
        description="Search every movie and series, including ones not in the library yet."
      />
    )
  }
  if (result.isPending) {
    return (
      <div className={GRID_CLASS} aria-hidden>
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton key={i} className="aspect-[2/3] rounded-md" />
        ))}
      </div>
    )
  }
  if (result.isError) {
    return (
      <div className="flex flex-col items-start gap-3 py-12">
        <p>Couldn't search right now.</p>
        <Button variant="secondary" onClick={() => void result.refetch()}>
          Try again
        </Button>
      </div>
    )
  }
  if (result.data.results.length === 0) {
    return (
      <EmptyState
        className="border-0"
        icon={<SearchXIcon />}
        title={`Nothing matches “${query}”`}
        description="Check the spelling, or try a different title."
      />
    )
  }
  return (
    <ul className={GRID_CLASS}>
      {result.data.results.map((item) => (
        <li key={`${item.kind}-${item.tmdbId}`}>
          <DiscoverCard result={item} query={query} />
        </li>
      ))}
    </ul>
  )
}
