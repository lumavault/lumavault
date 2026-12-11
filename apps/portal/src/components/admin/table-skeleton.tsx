import { Skeleton } from '@lumavault/ui/components/ui/skeleton'

export interface TableSkeletonProps {
  columns: number
  rows?: number
}

/** A placeholder shaped like the table that is about to load, so the page does not jump. */
export function TableSkeleton({ columns, rows = 4 }: TableSkeletonProps) {
  const cells = Array.from({ length: columns }, (_, index) => index)

  return (
    <div
      aria-hidden="true"
      className="flex flex-col overflow-hidden rounded-md border"
    >
      <div className="flex gap-4 border-b bg-muted/40 px-3 py-3">
        {cells.map((cell) => (
          <Skeleton key={cell} className="h-3 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className="flex gap-4 border-b px-3 py-3.5 last:border-0"
        >
          {cells.map((cell) => (
            <Skeleton
              key={cell}
              className="h-3.5 flex-1"
              style={{ opacity: 1 - row * 0.18 }}
            />
          ))}
        </div>
      ))}
    </div>
  )
}
