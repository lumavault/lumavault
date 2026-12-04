import * as React from 'react'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import { CinemaLogo } from '#/components/brand/cinema-logo'
import { AccountMenu } from '#/layout/account-menu'
import { TopBarSearch } from '#/layout/top-bar-search'

// TanStack marks the current link with data-status=active.
const NAV_LINK_CLASS =
  'rounded-sm text-sm font-medium text-foreground/70 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[status=active]:text-foreground'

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
          className="flex items-center gap-2.5 rounded-sm text-lg font-extrabold tracking-tight whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <CinemaLogo className="h-5 w-auto shrink-0" />
          <span>
            <span className="hidden sm:inline">LumaVault</span> Cinema
          </span>
        </Link>
        <nav aria-label="Main" className="flex items-center gap-4 sm:gap-6">
          {/* Phones drop this link to make room; the logo also goes Home. */}
          <Link
            to="/"
            className={cn(NAV_LINK_CLASS, 'hidden sm:inline')}
            activeOptions={{ exact: true, includeSearch: false }}
          >
            Home
          </Link>
          <Link
            to="/browse"
            search={{ tab: 'movies' }}
            className={NAV_LINK_CLASS}
          >
            Movies
          </Link>
          <Link
            to="/browse"
            search={{ tab: 'series' }}
            className={NAV_LINK_CLASS}
          >
            Series
          </Link>
          <Link to="/discover" className={NAV_LINK_CLASS}>
            Discover
          </Link>
          <Link to="/requests" className={NAV_LINK_CLASS}>
            Requests
          </Link>
        </nav>
        <div className="ml-auto flex items-center gap-2 sm:gap-4">
          <TopBarSearch />
          <AccountMenu />
        </div>
      </div>
    </header>
  )
}
