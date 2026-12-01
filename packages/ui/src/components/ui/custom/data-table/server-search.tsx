import * as React from 'react'
import { Button } from '#components/ui/button'
import { Input } from '#components/ui/input'
import { SearchIcon } from 'lucide-react'

export interface DataTableServerSearchProps {
  /** The submitted query the server is filtering by. */
  query: string
  /** Called with the trimmed query on Search, and with an empty string on Clear. */
  onQueryChange: (query: string) => void
  placeholder: string
}

// The parent keys this by query so the draft resets whenever the submitted query changes.
export function DataTableServerSearch({
  query,
  onQueryChange,
  placeholder,
}: DataTableServerSearchProps) {
  const [draft, setDraft] = React.useState(query)

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        onQueryChange(draft.trim())
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <Input
        type="search"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="w-full max-w-xs sm:w-64"
      />
      <Button type="submit" variant="outline" size="sm">
        <SearchIcon data-icon="inline-start" />
        Search
      </Button>
      {query ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onQueryChange('')}
        >
          Clear
        </Button>
      ) : null}
    </form>
  )
}
