import * as React from 'react'
import { Button } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import { AccountMenu } from '#/layout/account-menu'
import { SearchIcon } from 'lucide-react'

const NAV_LINK_CLASS =
  'rounded-sm text-sm font-medium text-foreground/70 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
const NAV_ACTIVE_PROPS = { className: 'text-foreground' }

function useScrolled(): boolean {
  const [scrolled, setScrolled] = React.useState(false)
  React.useEffect(() => {
    const update = () => setScrolled(window.scrollY > 8)
    update()
    window.addEventListener('scroll', update, { passive: true })
    return () => window.removeEventListener('scroll', update)
  }, [])
  return scrolled
}

// Sits over full-bleed art at the top of a page, then turns solid once the page scrolls.
export function TopBar() {
  const scrolled = useScrolled()

  return (
    <header
      data-scrolled={scrolled}
      className={cn(
        'fixed inset-x-0 top-0 z-40 transition-colors duration-300 motion-reduce:transition-none',
        scrolled
          ? 'bg-background/95 shadow-[0_1px_0_var(--border)] backdrop-blur'
          : 'bg-linear-to-b from-scrim/85 to-transparent',
      )}
    >
      <div className="mx-auto flex h-16 items-center gap-4 px-4 sm:gap-8 sm:px-8 lg:px-12">
        <Link
          to="/"
          className="rounded-sm text-lg font-extrabold tracking-tight whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="hidden sm:inline">LumaVault </span>Cinema
        </Link>
        <nav aria-label="Main" className="flex items-center gap-4 sm:gap-6">
          <Link
            to="/"
            className={NAV_LINK_CLASS}
            activeOptions={{ exact: true, includeSearch: false }}
            activeProps={NAV_ACTIVE_PROPS}
          >
            Home
          </Link>
          <Link
            to="/browse"
            search={{ tab: 'movies' }}
            className={NAV_LINK_CLASS}
            activeProps={NAV_ACTIVE_PROPS}
          >
            Movies
          </Link>
          <Link
            to="/browse"
            search={{ tab: 'series' }}
            className={NAV_LINK_CLASS}
            activeProps={NAV_ACTIVE_PROPS}
          >
            Series
          </Link>
        </nav>
        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label="Search"
            render={<Link to="/browse" search={{ tab: 'movies', q: '' }} />}
          >
            <SearchIcon className="size-5" />
          </Button>
          <AccountMenu />
        </div>
      </div>
    </header>
  )
}
