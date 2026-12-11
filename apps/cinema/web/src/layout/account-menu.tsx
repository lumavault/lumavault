import {
  buildPortalLoginUrl,
  useAuthConfig,
  useSignOut,
} from '@lumavault/ui/auth'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import { useViewer } from '@lumavault/ui/household'
import { goToUrl } from '#/lib/navigation'
import { LayoutGridIcon, LogOutIcon } from 'lucide-react'
import { toast } from 'sonner'

function initialOf(name: string | undefined, email: string | undefined) {
  return (name?.trim() || email?.trim() || '?').charAt(0).toUpperCase()
}

export function AccountMenu() {
  const { user } = useViewer()
  const { portalUrl } = useAuthConfig()
  const { signOut, isPending } = useSignOut()

  async function handleSignOut() {
    if (!(await signOut())) {
      toast.error('Could not sign out. Please try again.')
      return
    }
    goToUrl(buildPortalLoginUrl(portalUrl))
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label="Account"
            className="rounded-full"
          />
        }
      >
        <span className="flex size-8 items-center justify-center rounded-full bg-secondary text-sm font-semibold">
          {initialOf(user?.name, user?.email)}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
            <span className="truncate text-sm text-foreground">
              {user?.name}
            </span>
            <span className="truncate">{user?.email}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<a href={portalUrl} />}>
          <LayoutGridIcon />
          Open Portal
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={isPending}
          onClick={() => void handleSignOut()}
        >
          <LogOutIcon />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
