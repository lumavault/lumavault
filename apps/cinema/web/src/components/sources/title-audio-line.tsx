import * as React from 'react'
import {
  ChangeAudioDialog,
  type AudioTitleKind,
} from '#/components/sources/audio-language-dialog'
import {
  mainAudioOf,
  titleAudioText,
  useSetTitleAudio,
  useTitleAudio,
} from '#/components/sources/title-audio'

const LINE_CLASS = 'min-h-5 text-sm text-muted-foreground'

// Says which audio a movie or show has and lets any viewer change it for everyone. stored tells
// whether the library has a copy of the movie or of any episode.
export function TitleAudioLine({
  kind,
  tmdbId,
  stored = false,
}: {
  kind: AudioTitleKind
  tmdbId: number
  stored?: boolean
}) {
  const { audio, isPending: loading } = useTitleAudio(kind, tmdbId)
  const { setAudio, isPending: saving } = useSetTitleAudio(kind, tmdbId)
  const [changing, setChanging] = React.useState(false)

  if (!audio) {
    // Holds the line's place while it loads, so the page below does not jump.
    return loading ? <p aria-hidden className={LINE_CLASS} /> : null
  }
  return (
    <>
      <p className={LINE_CLASS}>
        {titleAudioText(audio)}{' '}
        <button
          type="button"
          aria-label="Change audio"
          disabled={saving}
          onClick={() => setChanging(true)}
          className="-my-2 ml-1 rounded-sm py-2 font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          Change
        </button>
      </p>
      <ChangeAudioDialog
        open={changing}
        kind={kind}
        stored={stored}
        originalLanguage={audio.originalLanguage}
        language={mainAudioOf(audio)}
        onConfirm={setAudio}
        onClose={() => setChanging(false)}
      />
    </>
  )
}
