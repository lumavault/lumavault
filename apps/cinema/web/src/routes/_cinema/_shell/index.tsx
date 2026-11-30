import {
  CinemaService,
  type GetHomeResponse,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { EmptyState } from '@lumavault/ui/components/ui/custom/empty-state'
import { FullScreenError } from '@lumavault/ui/components/ui/custom/page-states'
import { useQuery } from '@lumavault/ui/rpc'
import { createFileRoute } from '@tanstack/react-router'
import { HeroCarousel } from '#/components/home/hero-carousel'
import { HomeRows } from '#/components/home/home-rows'
import { HomeSkeleton } from '#/components/home/home-skeleton'
import { FilmIcon } from 'lucide-react'

function isEmptyHome(home: GetHomeResponse): boolean {
  return (
    home.heroes.length === 0 &&
    home.continueWatching.length === 0 &&
    home.recentlyAdded.length === 0 &&
    home.movies.length === 0 &&
    home.series.length === 0
  )
}

function HomeContent() {
  const homeQuery = useQuery(CinemaService.method.getHome)

  if (homeQuery.isPending) {
    return <HomeSkeleton />
  }
  if (homeQuery.isError) {
    return (
      <FullScreenError
        message="Couldn't load your home page."
        retryLabel="Try again"
        onRetry={() => void homeQuery.refetch()}
      />
    )
  }

  const home = homeQuery.data
  if (isEmptyHome(home)) {
    return (
      <div className="flex min-h-svh items-center px-4 pt-16">
        <EmptyState
          className="border-0"
          icon={<FilmIcon />}
          title="Nothing to watch yet"
          description="Movies and shows show up here once they're added to the library."
        />
      </div>
    )
  }

  return (
    <>
      {home.heroes.length > 0 ? (
        <HeroCarousel
          heroes={home.heroes}
          continueWatching={home.continueWatching}
        />
      ) : (
        <div className="h-24" />
      )}
      <HomeRows home={home} />
    </>
  )
}

function HomePage() {
  return (
    <>
      <h1 className="sr-only">Home</h1>
      <HomeContent />
    </>
  )
}

export const Route = createFileRoute('/_cinema/_shell/')({
  component: HomePage,
})
