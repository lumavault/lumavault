import type { Person } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from '@lumavault/ui/components/ui/avatar'
import { Link } from '@tanstack/react-router'

// First letters of the first and last words of a name, for people without a usable photo.
export function initials(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .map((word) => Array.from(word)[0] ?? '')
  const first = letters[0] ?? ''
  const last = letters.length > 1 ? (letters.at(-1) ?? '') : ''
  return (first + last).toUpperCase()
}

interface PersonCardProps {
  person: Person
  // Character name, or empty when TMDB has none.
  character: string
}

const CARD_CLASS =
  'flex w-28 flex-col items-center gap-2 rounded-md text-center outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-32'

// A round photo with the name and character beneath. The avatar shows initials while the photo
// is missing, loading, or failed to load. A person in the library links to Browse filtered to them;
// one on a title outside the library has no ID and stays plain.
export function PersonCard({ person, character }: PersonCardProps) {
  const body = (
    <>
      <Avatar className="size-24 text-2xl sm:size-28">
        {person.photoUrl ? <AvatarImage src={person.photoUrl} alt="" /> : null}
        <AvatarFallback aria-hidden className="text-2xl">
          {initials(person.name)}
        </AvatarFallback>
      </Avatar>
      <div className="flex flex-col">
        <span className="text-sm font-medium text-balance">{person.name}</span>
        {character ? (
          <span className="text-xs text-pretty text-muted-foreground">
            {character}
          </span>
        ) : null}
      </div>
    </>
  )
  return person.id ? (
    <Link to="/browse" search={{ person: person.id }} className={CARD_CLASS}>
      {body}
    </Link>
  ) : (
    <div
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- row arrow keys land here when there is no link
      tabIndex={0}
      className={CARD_CLASS}
    >
      {body}
    </div>
  )
}
