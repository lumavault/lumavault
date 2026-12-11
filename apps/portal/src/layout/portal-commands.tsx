import { useTheme } from '@lumavault/ui/components/theme-provider'
import { useSidebar } from '@lumavault/ui/components/ui/sidebar'
import { useViewer } from '@lumavault/ui/household'
import {
  ShortcutRegistration,
  useShortcutAction,
} from '@lumavault/ui/shortcuts'
import { useRouter } from '@tanstack/react-router'
import { portalConfig } from '#/config'
import { APP_CATALOG } from '#/lib/apps'
import {
  LaptopIcon,
  LogOutIcon,
  MoonIcon,
  PanelLeftIcon,
  SunIcon,
} from 'lucide-react'

import {
  ACCOUNT_NAV,
  ADMIN_NAV,
  PRIMARY_NAV,
  useSignOutAndLeave,
  type NavItem,
} from './app-sidebar'

/** Palette group headings, in the order the palette and the shortcut sheet list them. */
export const PORTAL_COMMAND_GROUPS = [
  'Actions',
  'Navigation',
  'Server Admin',
  'Tables',
  'Apps',
  'Preferences',
  'Account',
  'Help',
  'Table view',
] as const

function NavRegistration({ item, group }: { item: NavItem; group: string }) {
  const router = useRouter()
  return (
    <ShortcutRegistration
      id={`nav.${item.to}`}
      label={`Go to ${item.title}`}
      group={group}
      keys={item.keys}
      icon={item.icon}
      keywords={[item.title]}
      run={() => void router.navigate({ to: item.to })}
    />
  )
}

/** Registers the portal-wide actions: navigation, apps, theme, sidebar and sign out. */
export function PortalCommands() {
  const viewer = useViewer()
  const { setTheme } = useTheme()
  const { toggleSidebar } = useSidebar()
  const signOut = useSignOutAndLeave()
  const enabledApps = new Set(viewer.enabledApps)

  useShortcutAction({
    id: 'sidebar.toggle',
    label: 'Toggle sidebar',
    group: 'Preferences',
    keys: '[',
    icon: PanelLeftIcon,
    run: toggleSidebar,
  })
  useShortcutAction({
    id: 'theme.light',
    label: 'Use light theme',
    group: 'Preferences',
    icon: SunIcon,
    keywords: ['appearance', 'mode'],
    run: () => setTheme('light'),
  })
  useShortcutAction({
    id: 'theme.dark',
    label: 'Use dark theme',
    group: 'Preferences',
    icon: MoonIcon,
    keywords: ['appearance', 'mode'],
    run: () => setTheme('dark'),
  })
  useShortcutAction({
    id: 'theme.system',
    label: 'Match system theme',
    group: 'Preferences',
    icon: LaptopIcon,
    keywords: ['appearance', 'mode', 'auto'],
    run: () => setTheme('system'),
  })
  useShortcutAction({
    id: 'account.sign-out',
    label: 'Sign out',
    group: 'Account',
    icon: LogOutIcon,
    keywords: ['log out', 'logout'],
    enabled: !signOut.isPending,
    run: () => void signOut.run(),
  })

  return (
    <>
      {PRIMARY_NAV.map((item) => (
        <NavRegistration key={item.to} item={item} group="Navigation" />
      ))}
      <NavRegistration item={ACCOUNT_NAV} group="Account" />
      {viewer.isSuperAdmin
        ? ADMIN_NAV.map((item) => (
            <NavRegistration key={item.to} item={item} group="Server Admin" />
          ))
        : null}
      {APP_CATALOG.filter((item) => enabledApps.has(item.app)).map((item) => (
        <ShortcutRegistration
          key={item.app}
          id={`app.${item.app}`}
          label={`Open ${item.title}`}
          group="Apps"
          icon={item.icon}
          keywords={[item.description]}
          run={() => window.location.assign(portalConfig.appUrls[item.app])}
        />
      ))}
    </>
  )
}
