import type * as React from 'react'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@lumavault/ui/components/ui/tabs'

export interface AuthMethodTabsProps {
  passwordLabel?: string
  magicLinkLabel?: string
  passwordContent: React.ReactNode
  magicLinkContent: React.ReactNode
  onValueChange?: () => void
}

export function AuthMethodTabs({
  passwordLabel = 'Password',
  magicLinkLabel = 'Magic link',
  passwordContent,
  magicLinkContent,
  onValueChange,
}: AuthMethodTabsProps) {
  return (
    <Tabs defaultValue="password" onValueChange={onValueChange}>
      <TabsList className="w-full">
        <TabsTrigger value="password" className="flex-1">
          {passwordLabel}
        </TabsTrigger>
        <TabsTrigger value="magic-link" className="flex-1">
          {magicLinkLabel}
        </TabsTrigger>
      </TabsList>

      <TabsContent value="password" className="pt-4">
        {passwordContent}
      </TabsContent>

      <TabsContent value="magic-link" className="pt-4">
        {magicLinkContent}
      </TabsContent>
    </Tabs>
  )
}
