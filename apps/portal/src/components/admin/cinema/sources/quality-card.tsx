import * as React from 'react'
import {
  CinemaSourcesService,
  QualityPreset,
  type QualityPresets,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/sources_pb'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@lumavault/ui/components/ui/card'
import { FormField } from '@lumavault/ui/components/ui/custom/form-field'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import { FieldGroup } from '@lumavault/ui/components/ui/field'
import { Input } from '@lumavault/ui/components/ui/input'
import { Skeleton } from '@lumavault/ui/components/ui/skeleton'
import { useAppForm } from '@lumavault/ui/form'
import {
  createConnectQueryKey,
  useMutation,
  useQueryClient,
} from '@lumavault/ui/rpc'
import { rpcErrorMessage } from '#/lib/format'
import { toast } from 'sonner'

const PRESET_NAMES: Record<QualityPreset, string> = {
  [QualityPreset.QUALITY_PRESET_UNSPECIFIED]: 'Not set',
  [QualityPreset.QUALITY_PRESET_4K_REMUX]: '4K Remux',
  [QualityPreset.QUALITY_PRESET_4K]: '4K',
  [QualityPreset.QUALITY_PRESET_1080P]: '1080p',
  [QualityPreset.QUALITY_PRESET_720P]: '720p',
  [QualityPreset.QUALITY_PRESET_PLAY_NOW]: 'Watchable floor',
}

const PRESET_NOTES: Record<QualityPreset, string> = {
  [QualityPreset.QUALITY_PRESET_UNSPECIFIED]: '',
  [QualityPreset.QUALITY_PRESET_4K_REMUX]:
    'The untouched disc copy. The largest files by far.',
  [QualityPreset.QUALITY_PRESET_4K]:
    'About 2.5 to 5 times the size of 1080p. Usually HEVC or AV1, which some browsers cannot play.',
  [QualityPreset.QUALITY_PRESET_1080P]:
    'Full HD, preferring H.264 so it plays in every browser.',
  [QualityPreset.QUALITY_PRESET_720P]: 'HD at the smallest size.',
  [QualityPreset.QUALITY_PRESET_PLAY_NOW]:
    'The quickest copy that can play right away. Fixed.',
}

// Play now has its own fixed preset, so the selectable modes never offer it.
const SELECTABLE_PRESETS = [
  QualityPreset.QUALITY_PRESET_4K_REMUX,
  QualityPreset.QUALITY_PRESET_4K,
  QualityPreset.QUALITY_PRESET_1080P,
  QualityPreset.QUALITY_PRESET_720P,
].map((value) => ({ value, label: PRESET_NAMES[value] }))

const MODE_FIELDS = [
  { name: 'whenReady', label: 'When ready' },
  { name: 'waitForQuality', label: 'Wait for quality' },
  { name: 'upgrade', label: 'Upgrades' },
] as const

interface QualityCardProps {
  presets: QualityPresets | undefined
  isPending: boolean
  errorMessage: string | undefined
}

export function QualityCard({
  presets,
  isPending,
  errorMessage,
}: QualityCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Quality</CardTitle>
        <CardDescription>
          The preset each request mode downloads at. When no source offers it,
          the next lower preset is picked. Stored copies below the upgrade
          preset are replaced once a better copy is found.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : errorMessage ? (
          <StatusAlert variant="destructive" description={errorMessage} />
        ) : presets ? (
          <QualityForm presets={presets} />
        ) : null}
      </CardContent>
    </Card>
  )
}

function QualityForm({ presets }: { presets: QualityPresets }) {
  const queryClient = useQueryClient()
  const setPresets = useMutation(CinemaSourcesService.method.setQualityPresets)
  const [formError, setFormError] = React.useState<string | null>(null)

  const form = useAppForm({
    defaultValues: {
      whenReady: presets.whenReady,
      waitForQuality: presets.waitForQuality,
      upgrade: presets.upgrade,
    },
    onSubmit: async ({ value }) => {
      setFormError(null)
      try {
        await setPresets.mutateAsync({ presets: value })
        toast.success('Quality presets saved.')
        await queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({
            schema: CinemaSourcesService.method.getQualityPresets,
            cardinality: 'finite',
          }),
        })
      } catch (err) {
        setFormError(rpcErrorMessage(err, 'Could not save the presets.'))
      }
    },
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
      noValidate
      className="flex flex-col gap-4"
    >
      {formError ? (
        <StatusAlert variant="destructive" description={formError} />
      ) : null}

      <form.AppForm>
        <FieldGroup>
          <FormField
            id="quality-play-now"
            label="Play now"
            description={PRESET_NOTES[QualityPreset.QUALITY_PRESET_PLAY_NOW]}
          >
            <Input
              id="quality-play-now"
              readOnly
              value={PRESET_NAMES[QualityPreset.QUALITY_PRESET_PLAY_NOW]}
            />
          </FormField>
          {MODE_FIELDS.map((mode) => (
            <form.AppField key={mode.name} name={mode.name}>
              {(field) => (
                <field.SelectField
                  label={mode.label}
                  description={PRESET_NOTES[field.state.value]}
                  items={SELECTABLE_PRESETS}
                  disabled={setPresets.isPending}
                />
              )}
            </form.AppField>
          ))}
        </FieldGroup>

        <div className="flex justify-end">
          <form.SubmitButton loading={setPresets.isPending}>
            Save presets
          </form.SubmitButton>
        </div>
      </form.AppForm>
    </form>
  )
}
