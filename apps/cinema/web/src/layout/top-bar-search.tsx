import * as React from 'react'
import { useDebouncedSearch } from '@lumavault/ui/hooks/use-debounced-search'
import { cn } from '@lumavault/ui/lib/utils'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { parseSearchPageSearch, SEARCH_MIN_LENGTH } from '#/lib/search'
import { ArrowLeftIcon, SearchIcon, XIcon } from 'lucide-react'

const ICON_BUTTON_CLASS =
  'flex size-9 items-center justify-center rounded-full text-foreground/80 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

// A search icon that opens into a field. Typing shows library and outside titles on the Search page.
// The field stays open on the Search page and starts empty on every other page.
export function TopBarSearch() {
  const location = useLocation()
  const navigate = useNavigate()
  const onSearch = location.pathname === '/search'
  const search = parseSearchPageSearch(onSearch ? location.search : {})
  const urlQuery = search.q ?? ''

  const inputRef = React.useRef<HTMLInputElement>(null)
  const [open, setOpen] = React.useState(onSearch)
  const { draft: value, setDraft: setValue } = useDebouncedSearch(
    urlQuery,
    (q) => {
      // Emptying the field on the Search page shows its prompt; elsewhere there is nothing to clear.
      if (q === '') {
        if (onSearch) {
          void navigate({
            to: '/search',
            search: { type: search.type },
            replace: true,
          })
        }
        return
      }
      if (q.length < SEARCH_MIN_LENGTH) return
      void navigate({
        to: '/search',
        // Typing on the Search page keeps its type; from anywhere else it starts at All.
        search: { q, type: onSearch ? search.type : undefined },
        replace: onSearch,
      })
    },
  )

  // Open or close with the page when it changes from elsewhere, such as Back or a nav link, but never mid-typing.
  // Away from the Search page it also drops an unsent draft, such as a single letter.
  const { pathname } = location
  React.useEffect(() => {
    if (document.activeElement !== inputRef.current) {
      setOpen(pathname === '/search')
      if (pathname !== '/search') setValue('')
    }
  }, [pathname, urlQuery, setValue])

  function openField() {
    setOpen(true)
    // The input renders on the next commit.
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  function clear() {
    setValue('')
    inputRef.current?.focus()
  }

  if (!open) {
    return (
      <button
        type="button"
        aria-label="Search"
        className={ICON_BUTTON_CLASS}
        onClick={openField}
      >
        <SearchIcon className="size-5" />
      </button>
    )
  }

  return (
    <div
      className={cn(
        'max-md:absolute max-md:inset-0 max-md:z-10 max-md:flex max-md:items-center max-md:gap-2 max-md:bg-background/95 max-md:px-4 max-md:backdrop-blur',
      )}
    >
      <button
        type="button"
        aria-label="Close search"
        className={cn(ICON_BUTTON_CLASS, 'shrink-0 md:hidden')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen(false)}
      >
        <ArrowLeftIcon className="size-5" />
      </button>
      <div
        role="search"
        className={cn(
          'flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full border border-foreground/30 bg-background/80 pr-1 pl-3 backdrop-blur md:flex-none',
          'focus-within:border-foreground/70',
        )}
      >
        <SearchIcon
          aria-hidden
          className="size-4 shrink-0 text-foreground/70"
        />
        <input
          ref={inputRef}
          type="search"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setValue('')
              // The field stays open on the Search page, which shows its prompt once emptied.
              if (!onSearch) setOpen(false)
            }
          }}
          onBlur={() => {
            if (value.trim() === '' && !onSearch) setOpen(false)
          }}
          placeholder="Movies and series"
          aria-label="Search titles"
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-foreground/50 md:w-36 md:flex-none lg:w-48 [&::-webkit-search-cancel-button]:hidden"
        />
        {value ? (
          <button
            type="button"
            aria-label="Clear search"
            className={cn(ICON_BUTTON_CLASS, 'size-7 shrink-0')}
            // Keep focus in the field so blur does not close it first.
            onMouseDown={(event) => event.preventDefault()}
            onClick={clear}
          >
            <XIcon className="size-4" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
