import {
  CrewRole,
  type CastMember,
  type CatalogSearchResult,
  type CrewMember,
  type Genre,
  type Trailer,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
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

function crewLines(crew: CrewMember[]): string[] {
  return Object.entries(CREW_LABELS).flatMap(([role, label]) => {
    const names = crew
      .filter((member) => member.role === Number(role) && member.person)
      .map((member) => member.person?.name)
    return names.length > 0 ? [`${label} ${names.join(', ')}`] : []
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
      {lines.map((line) => (
        <p
          key={line}
          className="px-4 text-sm text-foreground/75 sm:px-8 lg:px-12"
        >
          {line}
        </p>
      ))}
    </div>
  )
}
