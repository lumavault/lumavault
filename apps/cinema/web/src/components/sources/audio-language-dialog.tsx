import { MissingAudio } from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { useAppForm } from '@lumavault/ui/form'
import { AUDIO_LANGUAGES } from '#/components/sources/constants'

// The audio fields of RequestTitle. An empty audioLanguage asks for the title's original language.
export interface AudioChoice {
  audioLanguage: string
  whenAudioMissing: MissingAudio
}

// What a request sends when the viewer does not pick, such as when joining a job already on its way.
export const ORIGINAL_AUDIO: AudioChoice = {
  audioLanguage: '',
  whenAudioMissing: MissingAudio.FALL_BACK_TO_ENGLISH,
}

// The select cannot hold an empty value, so the original language has its own key.
const ORIGINAL = 'original'

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })

// English name of an ISO 639-1 code, such as "Hindi" for "hi". A malformed code shows as itself.
export function languageName(code: string): string {
  try {
    return languageNames.of(code) ?? code
  } catch {
    return code
  }
}

const LANGUAGE_ITEMS = [
  { value: ORIGINAL, label: 'Original language' },
  ...AUDIO_LANGUAGES.map((code) => ({
    value: code,
    label: languageName(code),
  })),
]

const MISSING_ITEMS = [
  { value: MissingAudio.FALL_BACK_TO_ENGLISH, label: 'Fall back to English' },
  { value: MissingAudio.STOP, label: 'Stop' },
]

function AudioLanguageForm({
  onConfirm,
  onCancel,
}: {
  onConfirm: (audio: AudioChoice) => void
  onCancel: () => void
}) {
  const form = useAppForm({
    defaultValues: {
      language: ORIGINAL as string,
      whenMissing: MissingAudio.FALL_BACK_TO_ENGLISH as MissingAudio,
    },
    onSubmit: ({ value }) =>
      onConfirm({
        audioLanguage: value.language === ORIGINAL ? '' : value.language,
        whenAudioMissing: value.whenMissing,
      }),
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
        <FieldGroup>
          <form.AppField name="language">
            {(field) => (
              <field.SelectField
                label="Audio language"
                items={LANGUAGE_ITEMS}
              />
            )}
          </form.AppField>
          <form.AppField name="whenMissing">
            {(field) => (
              <field.SelectField
                label="If not found"
                description="What to do when no copy has this audio."
                items={MISSING_ITEMS}
              />
            )}
          </form.AppField>
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <form.SubmitButton>Request</form.SubmitButton>
        </DialogFooter>
      </form.AppForm>
    </form>
  )
}

// Asks which audio language to download before a request is sent. Opens fresh on the original
// language each time.
export function AudioLanguageDialog({
  open,
  label,
  onConfirm,
  onClose,
}: {
  open: boolean
  // What is requested, such as "episode 3".
  label?: string
  onConfirm: (audio: AudioChoice) => void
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
          <DialogTitle>Request in which language?</DialogTitle>
          <DialogDescription>
            {label ? `Pick the audio for ${label}. ` : ''}If it is already on
            its way for someone else, you get the same audio.
          </DialogDescription>
        </DialogHeader>
        <AudioLanguageForm
          onConfirm={(audio) => {
            onClose()
            onConfirm(audio)
          }}
          onCancel={onClose}
        />
      </DialogContent>
    </Dialog>
  )
}
