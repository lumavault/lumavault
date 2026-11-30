import { Button } from '@lumavault/ui/components/ui/button'
import { Link } from '@tanstack/react-router'

export function NotInLibrary({ message }: { message: string }) {
  return (
    <div className="flex min-h-svh flex-col items-start justify-center gap-5 px-6 sm:px-12">
      <h1 className="text-headline">{message}</h1>
      <Button size="lg" className="h-10 px-4 text-sm" render={<Link to="/" />}>
        Back to Home
      </Button>
    </div>
  )
}
