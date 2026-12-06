import type * as React from 'react'
import { ModeToggle } from '@lumavault/ui/components/ui/custom/mode-toggle'

import { BrandLockup } from './brand-mark'

export interface AuthLayoutProps {
  children: React.ReactNode
}

export function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <div className="lv-aurora flex min-h-svh flex-col bg-muted/40">
      <div className="absolute top-4 right-4">
        <ModeToggle />
      </div>
      <main className="flex flex-1 flex-col items-center justify-center gap-6 p-6 md:p-10">
        <BrandLockup />
        <div className="w-full max-w-md animate-in duration-500 ease-out fade-in-0 slide-in-from-bottom-3 motion-reduce:animate-none">
          {children}
        </div>
      </main>
      <footer className="px-6 pb-6 text-center text-xs text-muted-foreground">
        Self-hosted media vault
      </footer>
    </div>
  )
}
