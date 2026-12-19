import * as React from 'react'
import { useDebouncedSearch } from '@lumavault/ui/hooks/use-debounced-search'
import { cn } from '@lumavault/ui/lib/utils'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { parseBrowseSearch } from '#/lib/browse'
import { ArrowLeftIcon, SearchIcon, XIcon } from 'lucide-react'

const ICON_BUTTON_CLASS =
  'flex size-9 items-center justify-center rounded-full text-foreground/80 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'

// A search icon that opens into a field. Typing shows matching titles on the browse page.
export function TopBarSearch() {
  const location = useLocation()
  const navigate = useNavigate()
  const onBrowse = location.pathname === '/browse'
  const browse = parseBrowseSearch(onBrowse ? location.search : {})
  const urlQuery = browse.q ?? ''

  const inputRef = React.useRef<HTMLInputElement>(null)
  const [open, setOpen] = React.useState(urlQuery !== '')
  const { draft: value, setDraft: setValue } = useDebouncedSearch(
    urlQuery,
    (q) => {
      // Emptying the field away from the browse page has nothing to clear.
      if (q === '' && !onBrowse) return
      void navigate({
        to: '/browse',
        // Filters and sort stay, so a search narrows the page the viewer is on.
        search: { ...browse, q: q || undefined },
        replace: onBrowse,
      })
    },
  )

  // Open or close with the URL when it changes from elsewhere, such as Back or a nav link, but never mid-typing.
  React.useEffect(() => {
    if (document.activeElement !== inputRef.current) {
      setOpen(urlQuery !== '')
    }
  }, [urlQuery])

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
              setOpen(false)
            }
          }}
          onBlur={() => {
            if (value.trim() === '') setOpen(false)
          }}
          placeholder="Titles"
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
