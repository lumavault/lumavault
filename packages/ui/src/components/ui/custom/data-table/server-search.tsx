import * as React from 'react'
import { Button } from '#components/ui/button'
import { ShortcutKeys } from '#components/ui/custom/shortcut-keys'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '#components/ui/input-group'
import { useDebouncedSearch } from '#hooks/use-debounced-search'
import { useShortcutAction } from '#shortcuts'
import { SearchIcon } from 'lucide-react'

import { SERVER_SEARCH_KEYS } from './constants'

export interface DataTableServerSearchProps {
  /** The query the server is filtering by. */
  query: string
  /** Called with the trimmed query once typing pauses, on Enter, and with an empty string on Clear. */
  onQueryChange: (query: string) => void
  placeholder: string
  /** Registers / to focus this box, listed in the command palette under this id and label. */
  shortcut?: { id: string; label: string }
  /** Lets a parent focus the box, such as the full-screen view's own / key. */
  inputRef?: React.RefObject<HTMLInputElement | null>
}

export function DataTableServerSearch({
  query,
  onQueryChange,
  placeholder,
  shortcut,
  inputRef: parentInputRef,
}: DataTableServerSearchProps) {
  const search = useDebouncedSearch(query, onQueryChange)
  const ownInputRef = React.useRef<HTMLInputElement>(null)
  const inputRef = parentInputRef ?? ownInputRef

  useShortcutAction(
    shortcut && {
      id: shortcut.id,
      label: shortcut.label,
      group: 'Actions',
      keys: SERVER_SEARCH_KEYS,
      icon: SearchIcon,
      run: () => {
        inputRef.current?.focus()
        inputRef.current?.select()
      },
    },
  )

  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        search.submit()
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <InputGroup className="w-full max-w-xs sm:w-64">
        <InputGroupAddon>
          <SearchIcon aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          type="search"
          value={search.draft}
          onChange={(event) => search.setDraft(event.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-keyshortcuts={shortcut ? SERVER_SEARCH_KEYS : undefined}
        />
        {shortcut && !search.draft ? (
          <InputGroupAddon align="inline-end">
            <ShortcutKeys keys={SERVER_SEARCH_KEYS} />
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      {search.draft ? (
        <Button type="button" variant="ghost" size="sm" onClick={search.clear}>
          Clear
        </Button>
      ) : null}
    </form>
  )
}
