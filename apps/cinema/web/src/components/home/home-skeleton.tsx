import { Skeleton } from '@lumavault/ui/components/ui/skeleton'

const SKELETON_CARDS = 7

// Holds the hero and first rows in place while the home page loads.
export function HomeSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-10 pb-16">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-[75svh] max-h-[56rem] min-h-[30rem] w-full rounded-none bg-card" />
      {[0, 1].map((row) => (
        <div
          key={row}
          className="flex flex-col gap-3 overflow-hidden px-4 sm:px-8 lg:px-12"
        >
          <Skeleton className="h-5 w-40" />
          <div className="flex gap-3">
            {Array.from({ length: SKELETON_CARDS }, (_, card) => (
              <Skeleton
                key={card}
                className="aspect-[2/3] w-36 shrink-0 sm:w-40 2xl:w-50"
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
