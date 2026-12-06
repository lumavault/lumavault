import { buttonVariants } from '@lumavault/ui/components/ui/button'
import { cn } from '@lumavault/ui/lib/utils'
import { Link } from '@tanstack/react-router'
import { HouseIcon } from 'lucide-react'

import { AuthLayout } from './auth-layout'

export function NotFoundPage() {
  return (
    <AuthLayout>
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="lv-num bg-linear-to-br from-(--brand-from) to-(--brand-to) bg-clip-text text-7xl font-semibold tracking-tighter text-transparent">
          404
        </p>
        <h1 className="text-xl font-semibold">Page not found</h1>
        <p className="max-w-xs text-sm text-muted-foreground">
          This page does not exist, or it may have moved.
        </p>
        <Link to="/" className={cn(buttonVariants(), 'mt-2')}>
          <HouseIcon data-icon="inline-start" />
          Go home
        </Link>
      </div>
    </AuthLayout>
  )
}
