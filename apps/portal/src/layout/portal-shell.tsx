import * as React from 'react'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@lumavault/ui/components/ui/breadcrumb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  COMMAND_PALETTE_ACTION_ID,
  CommandPalette,
} from '@lumavault/ui/components/ui/custom/command-palette'
import { PendingShortcutIndicator } from '@lumavault/ui/components/ui/custom/pending-shortcut'
import { ShortcutKeys } from '@lumavault/ui/components/ui/custom/shortcut-keys'
import {
  SHORTCUTS_DIALOG_ACTION_ID,
  ShortcutsDialog,
} from '@lumavault/ui/components/ui/custom/shortcuts-dialog'
import { Separator } from '@lumavault/ui/components/ui/separator'
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from '@lumavault/ui/components/ui/sidebar'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@lumavault/ui/components/ui/tooltip'
import { isApplePlatform, useRunShortcutAction } from '@lumavault/ui/shortcuts'
import { Link, useLocation, useMatches } from '@tanstack/react-router'
import { KeyboardIcon, SearchIcon } from 'lucide-react'

import {
  ACCOUNT_NAV,
  ADMIN_NAV,
  AppSidebar,
  isRouteActive,
  PRIMARY_NAV,
} from './app-sidebar'
import { PORTAL_COMMAND_GROUPS, PortalCommands } from './portal-commands'

interface BreadcrumbTrail {
  parent?: { label: string; to: '/' | '/admin/households' }
  current: string
}

function breadcrumbsFor(pathname: string): BreadcrumbTrail {
  if (pathname === '/' || pathname === '') {
    return { current: 'Home' }
  }
  if (pathname.startsWith('/admin')) {
    const page = ADMIN_NAV.find((item) => isRouteActive(pathname, item.to))
    return {
      parent: { label: 'Server Admin', to: '/admin/households' },
      current: page?.title ?? 'Households',
    }
  }
  const page = [...PRIMARY_NAV, ACCOUNT_NAV].find(
    (item) => item.to !== '/' && isRouteActive(pathname, item.to),
  )
  return {
    parent: { label: 'Portal', to: '/' },
    current: page?.title ?? 'Portal',
  }
}

function HeaderCommands() {
  const runAction = useRunShortcutAction()

  return (
    <div className="ml-auto flex items-center gap-1.5 px-4">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="Open command palette"
        aria-keyshortcuts={isApplePlatform() ? 'Meta+K' : 'Control+K'}
        className="gap-2 bg-background/70 text-muted-foreground hover:border-ring/45 sm:w-56 sm:justify-start dark:bg-background/70"
        onClick={() => runAction(COMMAND_PALETTE_ACTION_ID)}
      >
        <SearchIcon data-icon="inline-start" />
        <span className="hidden flex-1 text-left sm:inline">
          Command palette
        </span>
        <ShortcutKeys
          keys="mod+k"
          className="hidden gap-0.5 sm:inline-flex"
          kbdClassName="h-4 min-w-4 px-0.5 text-[0.5625rem]"
        />
      </Button>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Keyboard shortcuts"
              aria-keyshortcuts="Shift+?"
              className="text-muted-foreground"
              onClick={() => runAction(SHORTCUTS_DIALOG_ACTION_ID)}
            />
          }
        >
          <KeyboardIcon />
        </TooltipTrigger>
        <TooltipContent>
          Keyboard shortcuts
          <ShortcutKeys keys="?" />
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

export interface PortalShellProps {
  children: React.ReactNode
}

export function PortalShell({ children }: PortalShellProps) {
  const location = useLocation()
  const trail = breadcrumbsFor(location.pathname)
  // The location changes as soon as a navigation starts, but the matches only
  // once the new page is ready, so the enter animation plays with the new page.
  const pageKey = useMatches({ select: (matches) => matches.at(-1)?.id })

  return (
    <TooltipProvider>
      <SidebarProvider>
        <AppSidebar />
        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 rounded-t-[inherit] bg-background/70 backdrop-blur-md supports-backdrop-filter:bg-background/50 md:h-16">
            <div className="flex items-center gap-2 px-4">
              <SidebarTrigger className="-ml-1" />
              <Separator
                orientation="vertical"
                className="mr-2 data-vertical:h-4 data-vertical:self-auto"
              />
              <Breadcrumb>
                <BreadcrumbList>
                  {trail.parent ? (
                    <>
                      <BreadcrumbItem className="hidden md:block">
                        <BreadcrumbLink render={<Link to={trail.parent.to} />}>
                          {trail.parent.label}
                        </BreadcrumbLink>
                      </BreadcrumbItem>
                      <BreadcrumbSeparator className="hidden md:block" />
                    </>
                  ) : null}
                  <BreadcrumbItem>
                    <BreadcrumbPage>{trail.current}</BreadcrumbPage>
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            </div>
            <HeaderCommands />
          </header>
          <main
            key={pageKey}
            className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 p-4 pt-2 animate-in fade-in-0 slide-in-from-bottom-1 duration-300 motion-reduce:animate-none md:p-6 md:pt-2"
          >
            {children}
          </main>
        </SidebarInset>
        <PortalCommands />
        <CommandPalette
          groupOrder={PORTAL_COMMAND_GROUPS}
          placeholder="Jump to a page or run an action…"
        />
        <ShortcutsDialog groupOrder={PORTAL_COMMAND_GROUPS} />
        <PendingShortcutIndicator />
      </SidebarProvider>
    </TooltipProvider>
  )
}
