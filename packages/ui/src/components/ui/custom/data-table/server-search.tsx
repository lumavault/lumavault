import { Button } from '#components/ui/button'
import { Input } from '#components/ui/input'
import { useDebouncedSearch } from '#hooks/use-debounced-search'

export interface DataTableServerSearchProps {
  /** The query the server is filtering by. */
  query: string
  /** Called with the trimmed query once typing pauses, on Enter, and with an empty string on Clear. */
  onQueryChange: (query: string) => void
  placeholder: string
}

export function DataTableServerSearch({
  query,
  onQueryChange,
  placeholder,
}: DataTableServerSearchProps) {
  const search = useDebouncedSearch(query, onQueryChange)

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        search.submit()
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <Input
        type="search"
        value={search.draft}
        onChange={(event) => search.setDraft(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="w-full max-w-xs sm:w-64"
      />
      {search.draft ? (
        <Button type="button" variant="ghost" size="sm" onClick={search.clear}>
          Clear
        </Button>
      ) : null}
    </form>
  )
}
