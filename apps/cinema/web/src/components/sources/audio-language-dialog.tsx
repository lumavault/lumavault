import * as React from 'react'
import type { TitleRequestStatus } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { useAppForm } from '@lumavault/ui/form'
import { AUDIO_LANGUAGES } from '#/components/sources/constants'

// What a request needs to know to ask about audio, both empty when unknown or not chosen.
export type TitleAudio = Pick<
  TitleRequestStatus,
  'originalLanguage' | 'mainAudioLanguage'
>

// Movies and shows word the question differently, since a show's answer covers every episode.
export type AudioTitleKind = 'movie' | 'series'

const NEVER_ASKED_LANGUAGE = 'en'

const DESCRIPTION: Record<AudioTitleKind, string> = {
  movie: 'Everyone gets this movie in this language.',
  series: 'Every episode uses this language, for everyone.',
}

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })

// English name of an ISO 639-1 code, such as "Hindi" for "hi". A malformed code shows as itself.
export function languageName(code: string): string {
  try {
    return languageNames.of(code) ?? code
  } catch {
    return code
  }
}

// The original language comes first, listed even when it is not one of the usual choices.
function languageItems(original: string) {
  const codes = new Set<string>(
    original ? [original, ...AUDIO_LANGUAGES] : AUDIO_LANGUAGES,
  )
  return [...codes].map((code) => ({ value: code, label: languageName(code) }))
}

function AudioLanguageForm({
  originalLanguage,
  onConfirm,
  onCancel,
}: {
  originalLanguage: string
  onConfirm: (language: string) => void
  onCancel: () => void
}) {
  const form = useAppForm({
    // Empty when the original language is unknown, so the viewer has to pick.
    defaultValues: { language: originalLanguage },
    onSubmit: ({ value }) => onConfirm(value.language),
  })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      <form.AppForm>
        <form.AppField name="language">
          {(field) => (
            <field.SelectField
              label="Main audio"
              placeholder="Pick a language"
              items={languageItems(originalLanguage)}
            />
          )}
        </form.AppField>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <form.Subscribe selector={(state) => state.values.language === ''}>
            {(empty) => (
              <form.SubmitButton disabled={empty}>Request</form.SubmitButton>
            )}
          </form.Subscribe>
        </DialogFooter>
      </form.AppForm>
    </form>
  )
}

function AudioLanguageDialog({
  open,
  kind,
  originalLanguage,
  onConfirm,
  onClose,
}: {
  open: boolean
  kind: AudioTitleKind
  originalLanguage: string
  onConfirm: (language: string) => void
  onClose: () => void
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Choose the main audio</DialogTitle>
          <DialogDescription>{DESCRIPTION[kind]}</DialogDescription>
        </DialogHeader>
        <AudioLanguageForm
          originalLanguage={originalLanguage}
          onConfirm={(language) => {
            onClose()
            onConfirm(language)
          }}
          onCancel={onClose}
        />
      </DialogContent>
    </Dialog>
  )
}

// Sends a request with the main audio language to save for the title, empty to leave it as it is.
type SendRequest = (audioLanguage: string) => void

/**
 * Asks for a title's main audio before its first request. English originals and titles with a
 * saved language send at once. The caller renders dialog beside its buttons.
 */
export function useAudioQuestion(
  kind: AudioTitleKind,
  audio: TitleAudio | undefined,
): { ask: (send: SendRequest) => void; dialog: React.ReactNode } {
  // The request waiting for an answer while the dialog is open. It keeps the language the dialog
  // opened on, since audio goes back to undefined whenever the page's statuses reload.
  const [pending, setPending] = React.useState<{
    send: SendRequest
    originalLanguage: string
  }>()
  const originalLanguage = audio?.originalLanguage ?? ''
  const settled =
    Boolean(audio?.mainAudioLanguage) ||
    originalLanguage === NEVER_ASKED_LANGUAGE
  return {
    ask: (send) =>
      settled ? send('') : setPending({ send, originalLanguage }),
    dialog: (
      <AudioLanguageDialog
        open={pending !== undefined}
        kind={kind}
        originalLanguage={pending?.originalLanguage ?? originalLanguage}
        onConfirm={(language) => pending?.send(language)}
        onClose={() => setPending(undefined)}
      />
    ),
  }
}
