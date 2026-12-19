import { Button } from '@lumavault/ui/components/ui/button'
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
    <Button
      variant="secondary"
      aria-pressed={saved}
      disabled={!isReady}
      onClick={toggle}
      className="h-11 gap-2 px-5 text-sm font-semibold"
    >
      <MyListIcon saved={saved} />
      My List
    </Button>
  )
}

// The card form, for a poster card's action slot. Touch screens have no hover, so it hides only where a
// fine pointer can hover the card to reveal it; keyboard focus always shows it.
export function MyListCardButton({
  title,
  name,
}: {
  title: MyListTitle
  name: string
}) {
  const { saved, isReady, toggle } = useMyList(title)
  return (
    <Button
      variant="secondary"
      size="icon-lg"
      aria-label={`My List: ${name}`}
      aria-pressed={saved}
      disabled={!isReady}
      onClick={toggle}
      className="size-8 rounded-full bg-scrim/70 text-foreground backdrop-blur-sm transition-opacity hover:bg-scrim focus-visible:opacity-100 pointer-fine:opacity-0 motion-reduce:transition-none [:hover>*>&]:opacity-100"
    >
      <MyListIcon saved={saved} />
    </Button>
  )
}
