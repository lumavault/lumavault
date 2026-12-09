import * as React from 'react'
import type { Client } from '@connectrpc/connect'
import {
  Namespace,
  type LumaVaultClient,
  type UploadProgress,
} from '@lumavault/sdk'
import type { CinemaService } from '@lumavault/sdk/gen/lumavault/cinema/v1/cinema_pb'
import {
  App,
  type IamService,
} from '@lumavault/sdk/gen/lumavault/iam/v1/iam_pb'
import { Progress } from '@lumavault/ui/components/ui/progress'
import { formatBytes } from '@lumavault/ui/lib/format-bytes'
import { rpcErrorMessage } from '#/lib/format'
import { toast } from 'sonner'

const ACCEPTED_EXTENSIONS = ['.mp4', '.mov']

export const ACCEPT_ATTRIBUTE = '.mp4,.mov,video/mp4,video/quicktime'

const CURRENT_TOAST_ID = 'cinema-upload-current'
const QUEUE_TOAST_ID = 'cinema-upload-queue'

export type UploadPhase =
  'queued' | 'preparing' | 'hashing' | 'uploading' | 'finishing'

export interface UploadItem {
  id: string
  file: File
  phase: UploadPhase
  loaded: number
  percentage: number
}

export interface UploadQueueState {
  current: UploadItem | null
  queued: readonly UploadItem[]
  managerOpen: boolean
}

export interface UploadDeps {
  iam: Client<typeof IamService>
  cinema: Client<typeof CinemaService>
  storage: Pick<LumaVaultClient, 'prepareUpload' | 'upload'>
  onAdded: () => void
}

export function isAcceptedVideo(name: string): boolean {
  const lower = name.toLowerCase()
  return ACCEPTED_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

export function phaseLabel(item: UploadItem): string {
  const percent = `${Math.floor(item.percentage)}%`
  switch (item.phase) {
    case 'queued':
      return 'Queued'
    case 'preparing':
      return 'Preparing'
    case 'hashing':
      return `Checking file, ${percent}`
    case 'uploading':
      return `Uploading ${formatBytes(BigInt(item.loaded))} of ${formatBytes(BigInt(item.file.size))}, ${percent}`
    case 'finishing':
      return 'Adding to the library'
  }
}

// Null renders an indeterminate bar for the steps that report no byte progress.
export function progressValue(item: UploadItem): number | null {
  return item.phase === 'hashing' || item.phase === 'uploading'
    ? item.percentage
    : null
}

// Lives outside React so uploads keep running after the dialog closes or the page changes.
class UploadQueue {
  #state: UploadQueueState = { current: null, queued: [], managerOpen: false }
  #listeners = new Set<() => void>()
  #deps: UploadDeps | null = null
  #controller: AbortController | null = null
  #draining = false
  #nextId = 0

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  getState = () => this.#state

  setManagerOpen(open: boolean) {
    this.#set({ managerOpen: open })
  }

  // Refuses files that are not MP4 or MOV before anything is reserved or sent.
  enqueue(files: readonly File[], deps: UploadDeps) {
    this.#deps = deps
    const accepted: UploadItem[] = []
    for (const file of files) {
      if (!isAcceptedVideo(file.name)) {
        toast.error(`${file.name} is not an MP4 or MOV file.`)
      } else if (file.size === 0) {
        toast.error(`${file.name} is empty.`)
      } else {
        this.#nextId += 1
        accepted.push({
          id: `upload-${this.#nextId}`,
          file,
          phase: 'queued',
          loaded: 0,
          percentage: 0,
        })
      }
    }
    if (accepted.length === 0) return
    this.#set({ queued: [...this.#state.queued, ...accepted] })
    void this.#drain()
  }

  remove(id: string) {
    this.#set({ queued: this.#state.queued.filter((item) => item.id !== id) })
  }

  abortCurrent() {
    this.#controller?.abort()
  }

  async #drain() {
    if (this.#draining) return
    this.#draining = true
    try {
      while (this.#state.queued.length > 0) {
        const [next, ...rest] = this.#state.queued
        if (!next) break
        this.#set({ current: { ...next, phase: 'preparing' }, queued: rest })
        await this.#run(next.id, next.file)
        this.#set({ current: null })
      }
    } finally {
      this.#draining = false
      toast.dismiss(CURRENT_TOAST_ID)
    }
  }

  async #run(id: string, file: File) {
    const deps = this.#deps
    if (!deps) return
    const controller = new AbortController()
    this.#controller = controller
    const { signal } = controller
    let reservationId = ''
    const onProgress = (progress: UploadProgress) =>
      this.#progress(id, progress)
    try {
      const upload = await deps.storage.prepareUpload(file, {
        signal,
        onProgress,
      })
      const prepared = await deps.iam.prepareUpload(
        {
          app: App.CINEMA,
          sizeBytes: BigInt(file.size),
          sharedLibrary: true,
          manifestHash: upload.manifestHash,
        },
        { signal },
      )
      reservationId = prepared.reservationId
      const object = await deps.storage.upload(upload, {
        namespace: Namespace.CINEMA,
        ticket: prepared.uploadTicket,
        signal,
        onProgress,
      })
      this.#patchCurrent(id, { phase: 'finishing' })
      // No signal here: once finishing starts the server owns the outcome, so the stop button is disabled.
      await deps.cinema.addMediaFile({ reservationId, objectId: object.id })
      reservationId = ''
      deps.onAdded()
      toast.success(`${file.name} was added to the library.`)
    } catch (err) {
      if (reservationId) {
        void deps.iam.cancelUpload({ reservationId }).catch(() => undefined)
      }
      if (signal.aborted) {
        toast(`Stopped uploading ${file.name}.`)
      } else {
        toast.error(`Could not upload ${file.name}.`, {
          description: rpcErrorMessage(err, 'The upload failed.'),
        })
      }
    } finally {
      this.#controller = null
    }
  }

  #progress(id: string, progress: UploadProgress) {
    const current = this.#state.current
    if (!current || current.id !== id) return
    // Hashing and uploading report per chunk; skip updates that would not change what is shown.
    if (
      current.phase === progress.phase &&
      Math.floor(current.percentage) === Math.floor(progress.percentage)
    ) {
      return
    }
    this.#patchCurrent(id, {
      phase: progress.phase,
      loaded: progress.loaded,
      percentage: progress.percentage,
    })
  }

  #patchCurrent(id: string, patch: Partial<UploadItem>) {
    const current = this.#state.current
    if (!current || current.id !== id) return
    this.#set({ current: { ...current, ...patch } })
  }

  #set(patch: Partial<UploadQueueState>) {
    this.#state = { ...this.#state, ...patch }
    this.#syncToasts()
    for (const listener of this.#listeners) listener()
  }

  #syncToasts() {
    const { current, queued } = this.#state
    const openManager = (event: React.MouseEvent) => {
      // Keep the toast up; the next queue change would bring it back anyway.
      event.preventDefault()
      this.setManagerOpen(true)
    }
    if (current) {
      toast.loading(`Uploading ${current.file.name}`, {
        id: CURRENT_TOAST_ID,
        duration: Infinity,
        description: (
          <div className="flex w-full flex-col gap-1.5">
            <span>{phaseLabel(current)}</span>
            <Progress
              value={progressValue(current)}
              aria-label={`Upload progress for ${current.file.name}`}
            />
          </div>
        ),
        action: { label: 'Manage', onClick: openManager },
      })
    }
    if (queued.length > 0) {
      toast(
        `${queued.length} ${queued.length === 1 ? 'upload' : 'uploads'} queued`,
        {
          id: QUEUE_TOAST_ID,
          duration: Infinity,
          description: `Next: ${queued[0]?.file.name ?? ''}`,
          action: { label: 'Manage', onClick: openManager },
        },
      )
    } else {
      toast.dismiss(QUEUE_TOAST_ID)
    }
  }
}

export const cinemaUploads = new UploadQueue()

export function useCinemaUploads(): UploadQueueState {
  return React.useSyncExternalStore(
    cinemaUploads.subscribe,
    cinemaUploads.getState,
  )
}
