import * as React from 'react'
import {
  CinemaService,
  type MediaFile,
} from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import { Button } from '@lumavault/ui/components/ui/button'
import { LoadingButton } from '@lumavault/ui/components/ui/custom/loading-button'
import { StatusAlert } from '@lumavault/ui/components/ui/custom/status-alert'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@lumavault/ui/components/ui/dialog'
import {
  createConnectQueryKey,
  useMutation,
  useQueryClient,
} from '@lumavault/ui/rpc'
import {
  EpisodesStep,
  SearchStep,
  SeasonsStep,
  type PickerStep,
} from '#/components/admin/cinema/catalog-picker'
import {
  catalogErrorMessage,
  initialSearch,
  matchRequestTarget,
  targetLabel,
  useTargetHasOtherFile,
  type MatchTarget,
} from '#/components/admin/cinema/match-target'
import { toast } from 'sonner'

interface MatchDialogProps {
  file: MediaFile
  onClose: () => void
}

// Mount with a key per file so each opening starts from a fresh search.
export function MatchDialog({ file, onClose }: MatchDialogProps) {
  const queryClient = useQueryClient()
  const startQuery = React.useMemo(() => initialSearch(file), [file])
  const [query, setQuery] = React.useState(startQuery)
  const [step, setStep] = React.useState<PickerStep>({ step: 'search' })
  const [selected, setSelected] = React.useState<MatchTarget | null>(null)
  const hasOtherFile = useTargetHasOtherFile(file, selected)

  const match = useMutation(CinemaService.method.matchMediaFile, {
    onSuccess: (response) => {
      void queryClient.invalidateQueries({
        queryKey: createConnectQueryKey({
          schema: CinemaService,
          cardinality: undefined,
        }),
      })
      if (selected) {
        toast.success(`Matched ${file.filename} to ${targetLabel(selected)}.`, {
          description: response.replacedExisting
            ? 'The file it had before was replaced and its storage freed.'
            : undefined,
        })
      }
      onClose()
    },
  })

  function handleOpenChange(open: boolean) {
    if (!open && !match.isPending) onClose()
  }

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Match {file.filename}</DialogTitle>
          <DialogDescription>
            Pick the movie, or the series, season, and episode this file plays.
          </DialogDescription>
        </DialogHeader>

        {step.step === 'search' ? (
          <SearchStep
            initialQuery={startQuery}
            query={query}
            onQueryChange={setQuery}
            selected={selected}
            onSelect={setSelected}
            onOpenSeries={(series) => setStep({ step: 'seasons', series })}
          />
        ) : step.step === 'seasons' ? (
          <SeasonsStep
            series={step.series}
            onBack={() => setStep({ step: 'search' })}
            onOpenSeason={(seasonNumber) =>
              setStep({ step: 'episodes', series: step.series, seasonNumber })
            }
          />
        ) : (
          <EpisodesStep
            series={step.series}
            seasonNumber={step.seasonNumber}
            selected={selected}
            onBack={() => setStep({ step: 'seasons', series: step.series })}
            onSelect={setSelected}
          />
        )}

        {selected && hasOtherFile ? (
          <StatusAlert
            title={`${targetLabel(selected)} already has a file`}
            description="Matching replaces that file and deletes it from the library."
          />
        ) : null}
        {match.error ? (
          <StatusAlert
            variant="destructive"
            description={catalogErrorMessage(
              match.error,
              'Could not save the match.',
            )}
          />
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={match.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <LoadingButton
            type="button"
            loading={match.isPending}
            disabled={!selected}
            onClick={() => {
              if (!selected) return
              match.mutate({
                mediaFileId: file.id,
                target: matchRequestTarget(selected),
              })
            }}
          >
            {selected ? `Match to ${targetLabel(selected)}` : 'Match'}
          </LoadingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
