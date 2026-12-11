import { AuthGuard } from '@lumavault/ui/auth'
import { Button } from '@lumavault/ui/components/ui/button'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { ShortcutKeys } from '@lumavault/ui/components/ui/custom/shortcut-keys'
import { createFileRoute, Link, Outlet } from '@tanstack/react-router'
import { ShieldAlertIcon } from 'lucide-react'

function AdminLayoutRoute() {
  return (
    <AuthGuard
      allowNoHousehold
      requireSuperAdmin
      forbiddenFallback={
        <div className="mx-auto flex w-full max-w-lg flex-col gap-6">
          <EmptyState
            icon={<ShieldAlertIcon />}
            title="Super-Admin access required"
            description="Only the server owner can manage households, creation invites, and instance accounts."
          >
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link to="/" />}
            >
              Back to Home
            </Button>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              Or press <ShortcutKeys keys="g h" announce /> from anywhere.
            </p>
          </EmptyState>
        </div>
      }
    >
      <Outlet />
    </AuthGuard>
  )
}

export const Route = createFileRoute('/_portal/admin')({
  component: AdminLayoutRoute,
})
