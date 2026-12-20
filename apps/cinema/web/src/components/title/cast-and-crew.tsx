import * as React from 'react'
import {
  CrewRole,
  type CastMember,
  type CatalogSearchResult,
  type CrewMember,
  type Genre,
  type Person,
  type Trailer,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Link } from '@tanstack/react-router'
import { MediaRow } from '#/components/title/media-row'
import { PersonCard } from '#/components/title/person-card'

// The details the title call returns beside the title itself.
export interface TitleCredits {
  genres: Genre[]
  cast: CastMember[]
  crew: CrewMember[]
  trailers: Trailer[]
  similarTitles: CatalogSearchResult[]
}

const CREW_LABELS: Record<number, string> = {
  [CrewRole.DIRECTOR]: 'Directed by',
  [CrewRole.CREATOR]: 'Created by',
}

interface CrewLine {
  label: string
  people: Person[]
}

function crewLines(crew: CrewMember[]): CrewLine[] {
  return Object.entries(CREW_LABELS).flatMap(([role, label]) => {
    const people = crew
      .filter((member) => member.role === Number(role) && member.person)
      .flatMap((member) => (member.person ? [member.person] : []))
    return people.length > 0 ? [{ label, people }] : []
  })
}

// The cast row and the director or creators line. Each is left out when there is nothing to show.
export function CastAndCrew({
  cast,
  crew,
}: Pick<TitleCredits, 'cast' | 'crew'>) {
  const people = cast.filter((member) => member.person)
  const lines = crewLines(crew)
  if (people.length === 0 && lines.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-4 pb-16">
      {people.length > 0 ? (
        <MediaRow title="Cast">
          {people.map((member, index) =>
            member.person ? (
              <PersonCard
                // Cast of a title outside the library has no person ID.
                key={member.person.id || `${index}:${member.person.name}`}
                person={member.person}
                character={member.character}
              />
            ) : null,
          )}
        </MediaRow>
      ) : null}
      {lines.map(({ label, people: names }) => (
        <p
          key={label}
          className="px-4 text-sm text-foreground/75 sm:px-8 lg:px-12"
        >
          {label}{' '}
          {names.map((person, index) => (
            <React.Fragment key={person.id || `${index}:${person.name}`}>
              {index > 0 ? ', ' : null}
              {person.id ? (
                <Link
                  to="/browse"
                  search={{ person: person.id }}
                  className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {person.name}
                </Link>
              ) : (
                person.name
              )}
            </React.Fragment>
          ))}
        </p>
      ))}
    </div>
  )
}
