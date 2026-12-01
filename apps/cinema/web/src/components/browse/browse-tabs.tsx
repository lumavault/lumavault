import { Link } from '@tanstack/react-router'
import type { BrowseTab } from '#/lib/browse'

const TABS: { tab: BrowseTab; label: string }[] = [
  { tab: 'movies', label: 'Movies' },
  { tab: 'series', label: 'Series' },
]

// Switches search results between Movies and Series without losing the query.
export function BrowseTabs({ tab, q }: { tab: BrowseTab; q: string }) {
  return (
    <nav aria-label="Browse" className="flex gap-1 rounded-full bg-card p-1">
      {TABS.map((item) => (
        <Link
          key={item.tab}
          to="/browse"
          search={q ? { tab: item.tab, q } : { tab: item.tab }}
          aria-current={item.tab === tab ? 'page' : undefined}
          className="rounded-full px-4 py-1.5 text-sm font-medium text-foreground/70 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-foreground aria-[current=page]:text-background motion-reduce:transition-none"
        >
          {item.label}
        </Link>
      ))}
    </nav>
  )
}
