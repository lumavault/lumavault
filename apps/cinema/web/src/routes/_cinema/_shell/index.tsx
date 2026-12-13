import { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { FullScreenError } from '@lumavault/ui/components/ui/custom/page-states'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { HeroCarousel } from '#/components/home/hero-carousel'
import { HomeRows } from '#/components/home/home-rows'
import { HomeSkeleton } from '#/components/home/home-skeleton'
import { continueWatchingEntries, isEmptyHome } from '#/lib/home'
import { FilmIcon } from 'lucide-react'

function HomePage() {
  const homeQuery = useQuery(CinemaService.method.getHome)
  const home = homeQuery.data

  return (
    <>
      <h1 className="sr-only">Home</h1>
      {homeQuery.isPending ? (
        <HomeSkeleton />
      ) : homeQuery.isError ? (
        <FullScreenError
          message="Couldn't load your home page."
          retryLabel="Try again"
          onRetry={() => void homeQuery.refetch()}
        />
      ) : !home || isEmptyHome(home) ? (
        <div className="flex min-h-svh items-center px-4 pt-16">
          <EmptyState
            className="border-0"
            icon={<FilmIcon />}
            title="Nothing to watch yet"
            description="Movies and shows show up here once they're added to the library."
          />
        </div>
      ) : (
        <>
          {home.heroes.length > 0 ? (
            <HeroCarousel
              heroes={home.heroes}
              continueWatching={continueWatchingEntries(home)}
            />
          ) : (
            <div className="h-24" />
          )}
          <HomeRows home={home} />
        </>
      )}
    </>
  )
}

export const Route = createFileRoute('/_cinema/_shell/')({
  component: HomePage,
})
