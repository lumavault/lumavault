import { Link } from '@tanstack/react-router'
import type { BrowseType } from '#/lib/browse'

const TYPES: { type: BrowseType | undefined; label: string }[] = [
  { type: undefined, label: 'All' },
  { type: 'movies', label: 'Movies' },
  { type: 'series', label: 'Series' },
]

// All, Movies or Series pills. The choice goes into the URL of the page and keeps its other fields.
export function TypeSwitch({
  to,
  type,
}: {
  to: '/browse' | '/search'
  type: BrowseType | undefined
}) {
  return (
    <nav aria-label="Type" className="flex gap-1 rounded-full bg-card p-1">
      {TYPES.map((item) => (
        <Link
          key={item.label}
          to={to}
          search={(prev) => ({ ...prev, type: item.type })}
          aria-current={item.type === type ? 'page' : undefined}
          className="rounded-full px-4 py-1.5 text-sm font-medium text-foreground/70 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-foreground aria-[current=page]:text-background motion-reduce:transition-none"
        >
          {item.label}
        </Link>
      ))}
    </nav>
  )
}
