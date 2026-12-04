import { useRef, useState } from 'react'
import type { SubtitleTrack } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@lumavault/ui/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@lumavault/ui/components/ui/popover'
import { ChevronDownIcon, SubtitlesIcon } from 'lucide-react'

import { SUBTITLE_SHORT_LIST_LANGUAGE } from './constants'
import {
  baseLanguage,
  canonicalLanguage,
  subtitleTrackLabel,
  subtitleTrackLabels,
} from './track-labels'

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
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const commandRef = useRef<HTMLDivElement>(null)

  if (tracks.length === 0) {
    return null
  }

  const labels = subtitleTrackLabels(tracks)
  const shortList = tracks.filter(
    (track) =>
      baseLanguage(track.language) === SUBTITLE_SHORT_LIST_LANGUAGE ||
      track.id === activeTrackId,
  )
  const hasShortListLanguage = tracks.some(
    (track) => baseLanguage(track.language) === SUBTITLE_SHORT_LIST_LANGUAGE,
  )
  // Videos with no tracks in the short-list language open straight to the full list.
  const showAll = expanded || !hasShortListLanguage
  const visibleTracks = showAll ? tracks : shortList
  const hiddenCount = tracks.length - shortList.length

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (!next) {
      setExpanded(false)
    }
    onOpenChange(next)
  }

  function select(trackId: string | null) {
    onSelectTrack(trackId)
    handleOpenChange(false)
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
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
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        className="w-64 p-0"
        initialFocus={commandRef}
      >
        <Command ref={commandRef} label="Subtitles">
          {showAll ? (
            <CommandInput autoFocus placeholder="Search languages" />
          ) : null}
          <CommandList>
            <CommandEmpty>No subtitles found.</CommandEmpty>
            <CommandGroup heading="Subtitles">
              <CommandItem
                value="Off"
                data-checked={activeTrackId === null}
                onSelect={() => select(null)}
              >
                Off
              </CommandItem>
              {visibleTracks.map((track) => {
                const label = labels.get(track.id) ?? subtitleTrackLabel(track)
                const canonical = canonicalLanguage(track.language)
                const keywords = [track.language, canonical].filter(Boolean)
                return (
                  <CommandItem
                    key={track.id}
                    value={label}
                    keywords={keywords}
                    data-checked={track.id === activeTrackId}
                    onSelect={() => select(track.id)}
                  >
                    {label}
                  </CommandItem>
                )
              })}
              {!showAll && hiddenCount > 0 ? (
                <CommandItem
                  value="Show more"
                  className="text-muted-foreground [&>svg:last-child]:hidden"
                  onSelect={() => setExpanded(true)}
                >
                  <ChevronDownIcon />
                  Show more ({hiddenCount})
                </CommandItem>
              ) : null}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
