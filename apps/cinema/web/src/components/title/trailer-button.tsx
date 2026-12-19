import * as React from 'react'
import type { Trailer } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { SECONDARY_BUTTON_CLASS } from '#/components/title/title-buttons'
import { ClapperboardIcon, ExternalLinkIcon } from 'lucide-react'

const EMBED_ORIGIN = 'https://www.youtube-nocookie.com'
const WATCH_URL = 'https://www.youtube.com/watch'

// The first stored trailer plays, which can be in the original language. Nothing
// reaches YouTube until the viewer presses the button; closing the dialog removes the frame.
export function TrailerButton({ trailers }: { trailers: Trailer[] }) {
  const [open, setOpen] = React.useState(false)
  const trailer = trailers[0]
  if (!trailer) {
    return null
  }
  const key = encodeURIComponent(trailer.youtubeKey)
  const name = trailer.name || 'Trailer'
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={SECONDARY_BUTTON_CLASS}
      >
        <ClapperboardIcon className="size-4" />
        Trailer
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription className="sr-only">
            Trailer player
          </DialogDescription>
          {/* No referrerPolicy: YouTube needs the page's referrer to allow playback. */}
          <iframe
            title={name}
            src={`${EMBED_ORIGIN}/embed/${key}?autoplay=1`}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            className="aspect-video w-full rounded-lg bg-black"
          />
          <a
            href={`${WATCH_URL}?v=${key}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            Watch on YouTube
            <ExternalLinkIcon className="size-3.5" />
          </a>
        </DialogContent>
      </Dialog>
    </>
  )
}
