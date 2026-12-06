import * as React from 'react'
import { useSignOut } from '@lumavault/ui/auth'
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from '@lumavault/ui/components/ui/avatar'
import { ModeToggle } from '@lumavault/ui/components/ui/custom/mode-toggle'
import { ShortcutKeys } from '@lumavault/ui/components/ui/custom/shortcut-keys'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@lumavault/ui/components/ui/sidebar'
import { useViewer } from '@lumavault/ui/household'
import {
  Link,
  useLocation,
  useRouter,
  type LinkProps,
} from '@tanstack/react-router'
import { initialsFor } from '#/lib/format'
import {
  Building2Icon,
  ChevronsUpDownIcon,
  FilmIcon,
  HomeIcon,
  KeyRoundIcon,
  LogOutIcon,
  MailIcon,
  ScrollTextIcon,
  TvIcon,
  UserCircleIcon,
  UsersIcon,
  WrenchIcon,
} from 'lucide-react'
import { toast } from 'sonner'

import { BrandMark } from './brand-mark'

export interface NavItem {
  title: string
  to: NonNullable<LinkProps['to']>
  icon: React.ComponentType<{ className?: string }>
  /** Two-key go-to shortcut, Linear style. */
  keys: string
}

export const PRIMARY_NAV: readonly NavItem[] = [
  { title: 'Home', to: '/', icon: HomeIcon, keys: 'g h' },
  { title: 'Household', to: '/household', icon: UsersIcon, keys: 'g m' },
  { title: 'Pair TV', to: '/pair', icon: TvIcon, keys: 'g t' },
]

export const ACCOUNT_NAV: NavItem = {
  title: 'Account',
  to: '/account',
  icon: UserCircleIcon,
  keys: 'g s',
}

export const ADMIN_NAV: readonly NavItem[] = [
  {
    title: 'Households',
    to: '/admin/households',
    icon: Building2Icon,
    keys: 'g o',
  },
  { title: 'Invites', to: '/admin/invites', icon: MailIcon, keys: 'g i' },
  { title: 'Users', to: '/admin/users', icon: UsersIcon, keys: 'g u' },
  { title: 'API keys', to: '/admin/api-keys', icon: KeyRoundIcon, keys: 'g k' },
  { title: 'Cinema', to: '/admin/cinema', icon: FilmIcon, keys: 'g c' },
  { title: 'Workers', to: '/admin/workers', icon: WrenchIcon, keys: 'g w' },
  {
    title: 'Activity',
    to: '/admin/activity',
    icon: ScrollTextIcon,
    keys: 'g a',
  },
]

export function isRouteActive(pathname: string, target: string): boolean {
  if (target === '/') {
    return pathname === '/'
  }
  return pathname === target || pathname.startsWith(`${target}/`)
}

function UserIdentity({
  name,
  email,
  avatar,
  initials,
}: {
  name: string
  email: string
  avatar: string
  initials: string
}) {
  return (
    <>
      <Avatar className="size-8 rounded-lg">
        {avatar ? <AvatarImage src={avatar} alt={name} /> : null}
        <AvatarFallback className="rounded-lg">{initials}</AvatarFallback>
      </Avatar>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-medium">{name}</span>
        <span className="truncate text-xs text-muted-foreground">{email}</span>
      </div>
    </>
  )
}

/** Signs out and returns to the login page, or shows a toast when it fails. */
export function useSignOutAndLeave() {
  const router = useRouter()
  const { signOut, isPending } = useSignOut()

  async function run() {
    const ok = await signOut()
    if (!ok) {
      toast.error('Could not sign out. Please try again.')
      return
    }
    await router.navigate({ to: '/login', replace: true })
  }

  return { run, isPending }
}

function NavUser() {
  const { isMobile } = useSidebar()
  const viewer = useViewer()
  const signOut = useSignOutAndLeave()

  const name = viewer.user?.name || 'Account'
  const email = viewer.user?.email || ''
  const avatar = viewer.user?.imageUrl || ''
  const initials = initialsFor(viewer.user?.name, email)

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton size="lg" className="aria-expanded:bg-muted" />
            }
          >
            <UserIdentity
              name={name}
              email={email}
              avatar={avatar}
              initials={initials}
            />
            <ChevronsUpDownIcon className="ml-auto size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="min-w-56 rounded-lg"
            side={isMobile ? 'bottom' : 'right'}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                  <UserIdentity
                    name={name}
                    email={email}
                    avatar={avatar}
                    initials={initials}
                  />
                </div>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem render={<Link to="/account" />}>
                <UserCircleIcon />
                Account
                <ShortcutKeys keys={ACCOUNT_NAV.keys} className="ml-auto" />
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={signOut.isPending}
              onClick={() => void signOut.run()}
            >
              <LogOutIcon />
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

function NavGroup({
  label,
  items,
}: {
  label: string
  items: readonly NavItem[]
}) {
  const location = useLocation()
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((item) => (
            <SidebarMenuItem key={item.to}>
              <SidebarMenuButton
                isActive={isRouteActive(location.pathname, item.to)}
                tooltip={item.title}
                render={<Link to={item.to} />}
              >
                <item.icon />
                <span>{item.title}</span>
                <ShortcutKeys
                  keys={item.keys}
                  className="ml-auto opacity-0 transition-opacity group-hover/menu-item:opacity-100 group-has-focus-visible/menu-item:opacity-100 group-data-[collapsible=icon]:hidden"
                  kbdClassName="h-4 min-w-4 bg-sidebar text-[0.5625rem]"
                />
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const viewer = useViewer()
  const householdName = viewer.household?.name ?? 'No household'

  return (
    <Sidebar variant="inset" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" render={<Link to="/" />}>
              <BrandMark size="sm" />
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">LumaVault</span>
                <span className="truncate text-xs text-muted-foreground">
                  {householdName}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <NavGroup label="Portal" items={PRIMARY_NAV} />
        {viewer.isSuperAdmin ? (
          <NavGroup label="Server Admin" items={ADMIN_NAV} />
        ) : null}
      </SidebarContent>

      <SidebarFooter>
        <div className="flex items-center justify-between px-2 py-1">
          <span className="text-xs text-muted-foreground">Theme</span>
          <ModeToggle />
        </div>
        <NavUser />
      </SidebarFooter>
    </Sidebar>
  )
}
