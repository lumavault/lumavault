import * as React from 'react'
import type { CheckTitleAudioChangeResponse } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  AUDIO_DESCRIPTION,
  AudioLanguageDialog,
  languageName,
  type AudioTitleKind,
} from '#/components/sources/audio-language-dialog'
import {
  mainAudioOf,
  useAudioChangeCheck,
  type CopyAudio,
} from '#/components/sources/title-audio'

// Added when the title has stored copies, which are replaced later or never.
const STORED_COPY_NOTE: Record<AudioTitleKind, string> = {
  movie:
    'A copy already in the library stays until one in the new language is found.',
  series:
    'Episodes already in the library stay until copies in the new language are found.',
}

// What changing to the language does to downloads on their way, a sentence for each kind.
function affectedDownloads(
  { waitingDownloads, runningDownloads }: CheckTitleAudioChangeResponse,
  language: string,
): string[] {
  const name = languageName(language)
  const sentences: string[] = []
  if (waitingDownloads > 0) {
    sentences.push(
      waitingDownloads === 1
        ? `1 waiting download switches to ${name}.`
        : `${waitingDownloads} waiting downloads switch to ${name}.`,
    )
  }
  if (runningDownloads > 0) {
    sentences.push(
      runningDownloads === 1
        ? `1 running download finishes in its current language, and is replaced once a ${name} copy is found.`
        : `${runningDownloads} running downloads finish in their current language, and are replaced once ${name} copies are found.`,
    )
  }
  return sentences
}

/**
 * Asks for a title's new main audio, starting on the current one. Picking a language that affects
 * downloads on their way warns first. stored tells whether the library has a copy, which the dialog
 * then says is kept for now.
 */
export function ChangeAudioDialog({
  open,
  kind,
  tmdbId,
  stored,
  audio,
  onConfirm,
  onClose,
}: {
  open: boolean
  kind: AudioTitleKind
  tmdbId: number
  stored: boolean
  audio: CopyAudio
  onConfirm: (language: string) => void
  onClose: () => void
}) {
  const current = mainAudioOf(audio)
  // Empty until the viewer picks a language, each time the dialog opens.
  const [picked, setPicked] = React.useState('')
  const changes = picked !== '' && picked !== current
  const check = useAudioChangeCheck(kind, tmdbId, picked, changes)
  const affected =
    changes && check.data ? affectedDownloads(check.data, picked) : []

  return (
    <AudioLanguageDialog
      open={open}
      title="Change the main audio"
      description={
        stored
          ? `${AUDIO_DESCRIPTION[kind]} ${STORED_COPY_NOTE[kind]}`
          : AUDIO_DESCRIPTION[kind]
      }
      originalLanguage={audio.originalLanguage}
      language={current}
      submitLabel={affected.length > 0 ? 'Change anyway' : 'Save'}
      notice={
        affected.length > 0 ? (
          <StatusAlert
            variant="warning"
            description={affected.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          />
        ) : changes && check.isError ? (
          <StatusAlert
            variant="warning"
            description="Couldn't check if this affects downloads on their way."
          />
        ) : null
      }
      waiting={check.isFetching}
      onPick={setPicked}
      onConfirm={onConfirm}
      onClose={() => {
        setPicked('')
        onClose()
      }}
    />
  )
}
