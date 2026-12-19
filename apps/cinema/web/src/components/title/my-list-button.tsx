import { SECONDARY_BUTTON_CLASS } from '#/components/title/title-buttons'
import { useMyList, type MyListTitle } from '#/components/title/use-my-list'
import { CheckIcon, PlusIcon } from 'lucide-react'

function MyListIcon({ saved }: { saved: boolean }) {
  return saved ? (
    <CheckIcon className="size-4" />
  ) : (
    <PlusIcon className="size-4" />
  )
}

// The title page form, matching the Watched button beside it.
export function MyListButton({ title }: { title: MyListTitle }) {
  const { saved, isReady, toggle } = useMyList(title)
  return (
    <button
      type="button"
      aria-pressed={saved}
      disabled={!isReady}
      onClick={toggle}
      className={SECONDARY_BUTTON_CLASS}
    >
      <MyListIcon saved={saved} />
      My List
    </button>
  )
}

// The card form, for a poster card's action slot. Touch screens have no hover, so it hides only where a
// fine pointer can hover the card to reveal it; keyboard focus on it or its card link shows it.
export function MyListCardButton({
  title,
  name,
}: {
  title: MyListTitle
  name: string
}) {
  const { saved, isReady, toggle } = useMyList(title)
  return (
    <button
      type="button"
      aria-label={`My List: ${name}`}
      aria-pressed={saved}
      disabled={!isReady}
      onClick={toggle}
      className="flex size-8 items-center justify-center rounded-full bg-scrim/70 text-foreground outline-none backdrop-blur-sm transition-opacity hover:bg-scrim focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring disabled:text-foreground/50 pointer-fine:opacity-0 motion-reduce:transition-none [:focus-visible+*>&]:opacity-100 [:hover>*>&]:opacity-100"
    >
      <MyListIcon saved={saved} />
    </button>
  )
}
