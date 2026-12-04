import type { MyRequest } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { Link } from '@tanstack/react-router'
import { PlayIcon } from 'lucide-react'

// Opens a Ready title's library page: the movie, or the series for an episode.
export function ReadyLink({
  request,
  label,
  className,
}: {
  request: MyRequest
  label: string
  className?: string
}) {
  if (!request.libraryId) {
    return null
  }
  const link =
    request.target?.target.case === 'episode' ? (
      <Link to="/series/$seriesId" params={{ seriesId: request.libraryId }} />
    ) : (
      <Link to="/movie/$movieId" params={{ movieId: request.libraryId }} />
    )
  return (
    <Button render={link} aria-label={`Open ${label}`} className={className}>
      <PlayIcon aria-hidden className="size-4 fill-current" />
      Open
    </Button>
  )
}
