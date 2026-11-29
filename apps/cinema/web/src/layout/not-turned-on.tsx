import { useAuthConfig } from '@lumavault/ui/auth'
import { Button } from '@lumavault/ui/components/ui/button'

interface NotTurnedOnProps {
  householdName: string | undefined
}

export function NotTurnedOn({ householdName }: NotTurnedOnProps) {
  const { portalUrl } = useAuthConfig()

  return (
    <main className="flex min-h-svh items-center px-6 sm:px-12">
      <div className="flex max-w-xl flex-col items-start gap-5">
        <h1 className="text-headline text-balance">
          {householdName
            ? `Cinema isn't turned on for ${householdName}`
            : "You're not in a household yet"}
        </h1>
        <p className="text-base text-pretty text-muted-foreground">
          {householdName
            ? 'Ask the person who runs your LumaVault server to turn on Cinema for your household. Your other apps are still in the Portal.'
            : 'Join a household from an invite in the Portal, then come back to watch.'}
        </p>
        <Button
          size="lg"
          className="h-10 px-4 text-sm"
          render={<a href={portalUrl} />}
        >
          Go to the Portal
        </Button>
      </div>
    </main>
  )
}
