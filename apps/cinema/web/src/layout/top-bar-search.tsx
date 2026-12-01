import * as React from 'react'
import { cn } from '@lumavault/ui/lib/utils'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { parseBrowseSearch, SEARCH_DEBOUNCE_MS } from '#/lib/browse'
import { SearchIcon, XIcon } from 'lucide-react'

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
  const [value, setValue] = React.useState(urlQuery)
  const [open, setOpen] = React.useState(urlQuery !== '')

  // Follow the URL when it changes from elsewhere, such as Back or a nav link, but never mid-typing.
  React.useEffect(() => {
    if (document.activeElement !== inputRef.current) {
      setValue(urlQuery)
      setOpen(urlQuery !== '')
    }
  }, [urlQuery])

  React.useEffect(() => {
    const q = value.trim()
    if (q === urlQuery || (q === '' && !onBrowse)) {
      return
    }
    const timer = window.setTimeout(() => {
      void navigate({
        to: '/browse',
        search: q ? { tab: browse.tab, q } : { tab: browse.tab },
        replace: onBrowse,
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [value, urlQuery, onBrowse, browse.tab, navigate])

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
      role="search"
      className={cn(
        'flex h-9 items-center gap-2 rounded-full border border-foreground/30 bg-background/80 pr-1 pl-3 backdrop-blur',
        'focus-within:border-foreground/70',
      )}
    >
      <SearchIcon aria-hidden className="size-4 shrink-0 text-foreground/70" />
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
        className="w-28 bg-transparent text-sm outline-none placeholder:text-foreground/50 sm:w-48 [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          className={cn(ICON_BUTTON_CLASS, 'size-7')}
          // Keep focus in the field so blur does not close it first.
          onMouseDown={(event) => event.preventDefault()}
          onClick={clear}
        >
          <XIcon className="size-4" />
        </button>
      ) : null}
    </div>
  )
}
