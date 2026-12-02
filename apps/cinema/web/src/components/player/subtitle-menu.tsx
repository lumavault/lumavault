import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@lumavault/ui/components/ui/dropdown-menu'
import { SubtitlesIcon } from 'lucide-react'

import { subtitleTrackLabel, subtitleTrackLabels } from './subtitle-prefs'

const OFF_TRACK_VALUE = '__off__'

interface SubtitleMenuProps {
  tracks: readonly SubtitleTrack[]
  activeTrackId: string | null
  onSelectTrack: (trackId: string | null) => void
  onOpenChange: (open: boolean) => void
}

export function SubtitleMenu({
  tracks,
  activeTrackId,
  onSelectTrack,
  onOpenChange,
}: SubtitleMenuProps) {
  if (tracks.length === 0) {
    return null
  }

  const labels = subtitleTrackLabels(tracks)

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            aria-label="Subtitles"
            className="size-11 text-white hover:bg-white/10 hover:text-white [&_svg:not([class*=size-])]:size-6"
          />
        }
      >
        <SubtitlesIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="end"
        className="w-auto min-w-44 max-w-72"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>Subtitles</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={activeTrackId ?? OFF_TRACK_VALUE}
            onValueChange={(value) =>
              onSelectTrack(value === OFF_TRACK_VALUE ? null : value)
            }
          >
            <DropdownMenuRadioItem value={OFF_TRACK_VALUE} closeOnClick>
              Off
            </DropdownMenuRadioItem>
            {tracks.map((track) => (
              <DropdownMenuRadioItem
                key={track.id}
                value={track.id}
                closeOnClick
              >
                {labels.get(track.id) ?? subtitleTrackLabel(track)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
