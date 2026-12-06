import type { Role } from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Badge } from '@lumavault/ui/components/ui/badge'
import { roleLabel } from '@lumavault/ui/household'

import { GREETINGS_BY_HOUR } from './constants'

/** A time-of-day greeting for the viewer's local clock. */
export function greetingFor(date: Date): string {
  const hour = date.getHours()
  let text: string = GREETINGS_BY_HOUR[0].text
  for (const entry of GREETINGS_BY_HOUR) {
    if (hour >= entry.fromHour) text = entry.text
  }
  return text
}

export interface HomeGreetingProps {
  name?: string
  role: Role
}

// Lives in the header description, so the page heading stays the household name.
export function HomeGreeting({ name, role }: HomeGreetingProps) {
  const firstName = name?.trim().split(/\s+/)[0]
  const greeting = greetingFor(new Date())

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span>{firstName ? `${greeting}, ${firstName}` : greeting}</span>
      <Badge variant="outline">{roleLabel(role)}</Badge>
    </span>
  )
}
