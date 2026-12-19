import * as React from 'react'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import { CinemaLogo } from '#/components/brand/cinema-logo'
import { AccountMenu } from '#/layout/account-menu'
import { TopBarSearch } from '#/layout/top-bar-search'
import { MenuIcon } from 'lucide-react'

// TanStack marks the current link with data-status=active.
const NAV_LINK_CLASS =
  'rounded-sm text-sm font-medium text-foreground/70 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[status=active]:text-foreground'

const MOBILE_ITEM_CLASS =
  'data-[status=active]:font-semibold data-[status=active]:text-foreground'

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

function MobileNavMenu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label="Navigation menu"
            className="rounded-full md:hidden"
          />
        }
      >
        <MenuIcon className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuItem
          render={
            <Link
              to="/"
              className={MOBILE_ITEM_CLASS}
              activeOptions={{ exact: true, includeSearch: false }}
            />
          }
        >
          Home
        </DropdownMenuItem>
        <DropdownMenuItem
          render={
            <Link
              to="/browse"
              search={{ tab: 'movies' }}
              className={MOBILE_ITEM_CLASS}
            />
          }
        >
          Movies
        </DropdownMenuItem>
        <DropdownMenuItem
          render={
            <Link
              to="/browse"
              search={{ tab: 'series' }}
              className={MOBILE_ITEM_CLASS}
            />
          }
        >
          Series
        </DropdownMenuItem>
        <DropdownMenuItem
          render={<Link to="/my-list" className={MOBILE_ITEM_CLASS} />}
        >
          My List
        </DropdownMenuItem>
        <DropdownMenuItem
          render={<Link to="/discover" className={MOBILE_ITEM_CLASS} />}
        >
          Discover
        </DropdownMenuItem>
        <DropdownMenuItem
          render={<Link to="/requests" className={MOBILE_ITEM_CLASS} />}
        >
          Requests
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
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
      <div className="relative mx-auto flex h-16 items-center gap-4 px-4 sm:px-6 md:gap-6 lg:gap-8 lg:px-12">
        <Link
          to="/"
          className="flex shrink-0 items-center gap-2.5 rounded-sm text-lg font-extrabold tracking-tight whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <CinemaLogo className="h-5 w-auto shrink-0" />
          <span>
            <span className="hidden lg:inline">LumaVault</span> Cinema
          </span>
        </Link>
        <nav
          aria-label="Main"
          className="hidden items-center gap-5 md:flex lg:gap-6"
        >
          <Link
            to="/"
            className={NAV_LINK_CLASS}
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
          <Link to="/my-list" className={NAV_LINK_CLASS}>
            My List
          </Link>
          <Link to="/discover" className={NAV_LINK_CLASS}>
            Discover
          </Link>
          <Link to="/requests" className={NAV_LINK_CLASS}>
            Requests
          </Link>
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2 lg:gap-4">
          <TopBarSearch />
          <AccountMenu />
          <MobileNavMenu />
        </div>
      </div>
    </header>
  )
}
