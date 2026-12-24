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
import { AUDIO_LANGUAGES, ENGLISH } from '#/components/sources/constants'

// What a request needs to know to ask about audio, both empty when unknown or not chosen.
export type TitleAudio = Pick<
  TitleRequestStatus,
  'originalLanguage' | 'mainAudioLanguage'
>

// Movies and shows word the question differently, since a show's answer covers every episode.
export type AudioTitleKind = 'movie' | 'series'

const DESCRIPTION: Record<AudioTitleKind, string> = {
  movie: 'Everyone gets this movie in this language.',
  series: 'Every episode uses this language, for everyone.',
}

// Added when changing a title that has stored copies, which are replaced later or never.
const STORED_COPY_NOTE: Record<AudioTitleKind, string> = {
  movie:
    'A copy already in the library stays until one in the new language is found.',
  series:
    'Episodes already in the library stay until copies in the new language are found.',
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

// The original language comes first. It and the one in use are listed even when they are not among
// the usual choices.
function languageItems(original: string, current: string) {
  const codes = new Set(
    [original, current, ...AUDIO_LANGUAGES].filter((code) => code !== ''),
  )
  return [...codes].map((code) => ({ value: code, label: languageName(code) }))
}

function AudioLanguageForm({
  originalLanguage,
  language,
  submitLabel,
  onConfirm,
  onCancel,
}: {
  originalLanguage: string
  // The language the dropdown starts on, empty when none is known, so the viewer has to pick.
  language: string
  submitLabel: string
  onConfirm: (language: string) => void
  onCancel: () => void
}) {
  const form = useAppForm({
    defaultValues: { language },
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
              items={languageItems(originalLanguage, language)}
            />
          )}
        </form.AppField>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <form.Subscribe selector={(state) => state.values.language === ''}>
            {(empty) => (
              <form.SubmitButton disabled={empty}>
                {submitLabel}
              </form.SubmitButton>
            )}
          </form.Subscribe>
        </DialogFooter>
      </form.AppForm>
    </form>
  )
}

function AudioLanguageDialog({
  open,
  title,
  description,
  onConfirm,
  onClose,
  ...form
}: {
  open: boolean
  title: string
  description: string
  originalLanguage: string
  language: string
  submitLabel: string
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
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <AudioLanguageForm
          {...form}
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
  const asked = pending?.originalLanguage ?? originalLanguage
  const settled =
    Boolean(audio?.mainAudioLanguage) || originalLanguage === ENGLISH
  return {
    ask: (send) =>
      settled ? send('') : setPending({ send, originalLanguage }),
    dialog: (
      <AudioLanguageDialog
        open={pending !== undefined}
        title="Choose the main audio"
        description={DESCRIPTION[kind]}
        originalLanguage={asked}
        language={asked}
        submitLabel="Request"
        onConfirm={(language) => pending?.send(language)}
        onClose={() => setPending(undefined)}
      />
    ),
  }
}

/**
 * Asks for a title's new main audio, starting on the current one. stored tells whether the library
 * has a copy, which the dialog then says is kept for now.
 */
export function ChangeAudioDialog({
  open,
  kind,
  stored,
  originalLanguage,
  language,
  onConfirm,
  onClose,
}: {
  open: boolean
  kind: AudioTitleKind
  stored: boolean
  originalLanguage: string
  language: string
  onConfirm: (language: string) => void
  onClose: () => void
}) {
  return (
    <AudioLanguageDialog
      open={open}
      title="Change the main audio"
      description={
        stored
          ? `${DESCRIPTION[kind]} ${STORED_COPY_NOTE[kind]}`
          : DESCRIPTION[kind]
      }
      originalLanguage={originalLanguage}
      language={language}
      submitLabel="Save"
      onConfirm={onConfirm}
      onClose={onClose}
    />
  )
}
