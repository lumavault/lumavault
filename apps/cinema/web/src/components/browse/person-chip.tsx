import type { Person } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { useNavigate } from '@tanstack/react-router'
import { XIcon } from 'lucide-react'

// Names the person Browse is filtered to. One click on it clears the filter and keeps the rest.
export function PersonChip({ person }: { person: Person }) {
  const navigate = useNavigate({ from: '/browse' })
  return (
    <button
      type="button"
      aria-label={`Clear filter: ${person.name}`}
      onClick={() =>
        void navigate({ search: (prev) => ({ ...prev, person: undefined }) })
      }
      className="inline-flex items-center gap-2 rounded-full bg-card px-4 py-1.5 text-sm font-medium outline-none hover:bg-card/70 focus-visible:ring-2 focus-visible:ring-ring"
    >
      {person.name}
      <XIcon aria-hidden className="size-4" />
    </button>
  )
}
