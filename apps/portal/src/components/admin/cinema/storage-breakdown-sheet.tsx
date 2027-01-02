import {
  QualityTier,
  type MediaFile,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  CinemaSourcesService,
  StoredAudioKind,
  VideoCodec,
  type StoredAudio,
  type StoredObject,
  type StoredSubtitle,
  type StoredVideo,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { StackedBar } from '@lumavault/ui/components/ui/custom/stacked-bar'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@lumavault/ui/components/ui/sheet'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { cn } from '@lumavault/ui/lib/utils'
import { useQuery } from '@lumavault/ui/rpc'
import { matchedTitle } from '#/components/admin/cinema/match-target'
import { formatSubtitleLanguage } from '#/components/admin/cinema/subtitle-file'
import { rpcErrorMessage } from '#/lib/format'

const TIER_LABELS: Record<QualityTier, string> = {
  [QualityTier.QUALITY_TIER_UNSPECIFIED]: '',
  [QualityTier.QUALITY_TIER_4K]: '4K',
  [QualityTier.QUALITY_TIER_1080P]: '1080p',
  [QualityTier.QUALITY_TIER_720P]: '720p',
  [QualityTier.QUALITY_TIER_480P]: '480p',
}

const VIDEO_CODEC_LABELS: Record<VideoCodec, string> = {
  [VideoCodec.UNSPECIFIED]: '',
  [VideoCodec.H264]: 'H.264',
  [VideoCodec.HEVC]: 'HEVC',
  [VideoCodec.AV1]: 'AV1',
}

const AUDIO_CODEC_LABELS: Record<string, string> = {
  aac: 'AAC',
  ac3: 'AC-3',
  eac3: 'E-AC-3',
}

const CHANNEL_LABELS: Record<number, string> = {
  1: 'mono',
  2: 'stereo',
  6: '5.1',
  8: '7.1',
}

const FALLBACK_LABELS: Partial<Record<StoredAudioKind, string>> = {
  [StoredAudioKind.AAC_FALLBACK]: 'AAC fallback',
  [StoredAudioKind.STEREO_FALLBACK]: 'Stereo fallback',
}

type SectionTitle = 'Video' | 'Audio' | 'Subtitles'

const SECTIONS: readonly SectionTitle[] = ['Video', 'Audio', 'Subtitles']

interface BreakdownRow {
  section: SectionTitle
  label: string
  /** Set under the row before it, as a fallback is under its track. */
  nested?: boolean
}

function videoLabel({ isCopy, codec, tier }: StoredVideo): string {
  const tierLabel = TIER_LABELS[tier]
  const codecLabel = VIDEO_CODEC_LABELS[codec]
  if (isCopy) {
    const name = tierLabel ? `${tierLabel} copy` : 'Copy'
    return codecLabel ? `${name}, ${codecLabel}` : name
  }
  const quality = [tierLabel, codecLabel].filter(Boolean).join(' ')
  return quality ? `Original, ${quality}` : 'Original'
}

// The language, then the track's own label, such as Commentary. A label that already starts with
// the language, such as English (SDH), stands alone.
function trackName({ language, label }: StoredAudio | StoredSubtitle): string {
  const name = formatSubtitleLanguage(language) || language
  const own = label.trim()
  return own.toLowerCase().startsWith(name.toLowerCase())
    ? own
    : [name, own].filter(Boolean).join(', ')
}

function audioLabel(audio: StoredAudio): string {
  const format = [
    CHANNEL_LABELS[audio.channels] ?? `${audio.channels} channels`,
    AUDIO_CODEC_LABELS[audio.codec] ?? audio.codec.toUpperCase(),
  ]
  return `${trackName(audio) || 'Unknown language'}, ${format.join(' ').trim()}`
}

function breakdownRow({ object }: StoredObject): BreakdownRow {
  switch (object.case) {
    case 'video':
      return { section: 'Video', label: videoLabel(object.value) }
    case 'audio': {
      const fallback = FALLBACK_LABELS[object.value.kind]
      return fallback
        ? { section: 'Audio', label: fallback, nested: true }
        : { section: 'Audio', label: audioLabel(object.value) }
    }
    case 'subtitle': {
      const name = trackName(object.value) || 'Unknown language'
      return {
        section: 'Subtitles',
        label:
          object.value.isForced && !/forced/i.test(name)
            ? `${name}, forced`
            : name,
      }
    }
    default:
      return { section: 'Video', label: 'Unknown' }
  }
}

interface StorageBreakdownSheetProps {
  /** File to show. The sheet is open while this is set. */
  file: MediaFile | null
  onClose: () => void
}

/** What a library file's storage is made of: each video, audio track and subtitle by size. */
export function StorageBreakdownSheet({
  file,
  onClose,
}: StorageBreakdownSheetProps) {
  return (
    <Sheet open={file !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-lg">
        {file ? (
          <>
            <SheetHeader>
              <SheetTitle>{matchedTitle(file) ?? file.filename}</SheetTitle>
              <SheetDescription>What this file stores.</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-6">
              <Breakdown mediaFileId={file.id} />
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

function Breakdown({ mediaFileId }: { mediaFileId: string }) {
  const { data, error, isPending } = useQuery(
    CinemaSourcesService.method.getMediaFileStorage,
    { mediaFileId },
    // Read again on each opening, so the total matches the Size of the row beside it.
    { staleTime: 0 },
  )
  if (isPending) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  }
  if (error) {
    return (
      <StatusAlert
        variant="destructive"
        description={rpcErrorMessage(
          error,
          'Could not load this file’s storage.',
        )}
      />
    )
  }

  const rows = data.objects.map((object) => ({
    ...breakdownRow(object),
    sizeBytes: object.sizeBytes,
  }))
  const sections = SECTIONS.map((title) => {
    const sectionRows = rows.filter((row) => row.section === title)
    return {
      title,
      rows: sectionRows,
      bytes: sectionRows.reduce((sum, row) => sum + row.sizeBytes, 0n),
    }
  }).filter((section) => section.rows.length > 0)

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <p className="lv-num text-2xl font-semibold tracking-tight">
          {formatBytes(data.totalBytes)}
        </p>
        <StackedBar
          aria-label="Storage by kind"
          max={data.totalBytes}
          formatValue={formatBytes}
          segments={sections.map(({ title, bytes }) => ({
            label: title,
            value: bytes,
          }))}
        />
      </div>
      {sections.map((section) => (
        <section
          key={section.title}
          aria-label={section.title}
          className="flex flex-col gap-2 text-sm"
        >
          <div className="flex items-baseline justify-between gap-4 font-medium">
            <h3>{section.title}</h3>
            <span className="lv-num">{formatBytes(section.bytes)}</span>
          </div>
          <ul className="divide-y rounded-md border">
            {section.rows.map((row, index) => (
              <li
                key={index}
                className={cn(
                  'flex items-baseline justify-between gap-4 px-3 py-2',
                  row.nested && 'pl-8 text-muted-foreground',
                )}
              >
                <span className="min-w-0 break-words">{row.label}</span>
                <span className="lv-num shrink-0 text-muted-foreground">
                  {formatBytes(row.sizeBytes)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
