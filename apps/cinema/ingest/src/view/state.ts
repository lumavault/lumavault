import { basename } from 'node:path'

import type { IngestEvent, ScannedRelease, VideoStep } from '../types.js'

// Recent log lines kept for the terminal view.
export const LOG_LINES = 8

export interface VideoView {
  path: string
  name: string
  retryAt: number | null
  failure: string | null
  done: boolean
}

export interface ReleaseView {
  name: string
  readyAt: number
  videos: VideoView[]
}

export interface ActiveVideo {
  path: string
  name: string
  step: VideoStep
  percent: number | null
}

export interface LogLine {
  at: number
  level: 'info' | 'error'
  text: string
}

export interface ViewState {
  email: string | null
  ingestDir: string | null
  releases: ReleaseView[]
  active: ActiveVideo | null
  /** Null while a pass is running. */
  nextScanAt: number | null
  log: LogLine[]
  stopping: boolean
}

export const initialState: ViewState = {
  email: null,
  ingestDir: null,
  releases: [],
  active: null,
  nextScanAt: null,
  log: [],
  stopping: false,
}

/** Folds one engine event into what the terminal view shows. */
export function reduce(
  state: ViewState,
  event: IngestEvent,
  now: number,
): ViewState {
  const log = (level: LogLine['level'], text: string) =>
    [...state.log, { at: now, level, text }].slice(-LOG_LINES)

  switch (event.type) {
    case 'ready':
      return {
        ...state,
        email: event.email,
        ingestDir: event.ingestDir,
        log: log('info', `signed in as ${event.email}`),
      }
    case 'scan':
      return {
        ...state,
        nextScanAt: null,
        releases: event.releases.map((r) => releaseView(r, state)),
      }
    case 'step':
      return {
        ...state,
        active: {
          path: event.video,
          name: basename(event.video),
          step: event.step,
          percent: event.percent,
        },
      }
    case 'ingested':
      return {
        ...state,
        active: null,
        releases: updateVideo(state.releases, event.video, { done: true }),
        log: log('info', `added ${basename(event.video)}`),
      }
    case 'failed':
      return {
        ...state,
        active: null,
        releases: updateVideo(state.releases, event.video, {
          failure: event.message,
          retryAt: event.retryAt,
        }),
        log: log(
          'error',
          `${basename(event.video)} failed: ${firstLine(event.message)}`,
        ),
      }
    case 'removed':
      return {
        ...state,
        releases: state.releases.filter((r) => r.name !== event.release),
        log: event.hadVideos
          ? state.log
          : log('info', `removed ${event.release}, nothing to ingest`),
      }
    case 'subtitles-imported':
      return {
        ...state,
        log: log(
          'info',
          `uploaded ${event.count} archived ${event.count === 1 ? 'subtitle' : 'subtitles'} for ${event.mediaFileId}`,
        ),
      }
    case 'subtitle-warning':
      return { ...state, log: log('error', firstLine(event.message)) }
    case 'idle':
      return { ...state, nextScanAt: event.nextScanAt }
    case 'error':
      return { ...state, log: log('error', firstLine(event.message)) }
  }
}

export type ReleaseStatus =
  | { kind: 'working'; video: ActiveVideo; done: number; total: number }
  | { kind: 'downloading' }
  | { kind: 'settling'; readyInMs: number }
  | { kind: 'failed'; retryInMs: number; message: string }
  | { kind: 'cleanup' }
  | { kind: 'queued'; done: number; total: number }

/** What a release is waiting on or doing right now. */
export function releaseStatus(
  release: ReleaseView,
  active: ActiveVideo | null,
  now: number,
): ReleaseStatus {
  const total = release.videos.length
  const done = release.videos.filter((v) => v.done).length
  if (active && release.videos.some((v) => v.path === active.path)) {
    return { kind: 'working', video: active, done, total }
  }
  if (release.readyAt === Infinity) return { kind: 'downloading' }
  if (release.readyAt > now) {
    return { kind: 'settling', readyInMs: release.readyAt - now }
  }
  if (total === 0) return { kind: 'cleanup' }
  const waiting = release.videos.filter((v) => !v.done)
  const failed = waiting.filter((v) => v.retryAt !== null && v.retryAt > now)
  if (waiting.length > 0 && failed.length === waiting.length) {
    const next = Math.min(...failed.map((v) => v.retryAt!))
    return {
      kind: 'failed',
      retryInMs: next - now,
      message: failed[0]!.failure ?? 'failed earlier',
    }
  }
  return { kind: 'queued', done, total }
}

/** What quitting now will cancel, so the user knows what is lost and what is kept. */
export function stoppingMessage(active: ActiveVideo | null): string {
  if (!active) return 'Quitting.'
  switch (active.step) {
    case 'probing':
    case 'converting':
    case 'subtitles':
      return `Quitting: cancelled converting ${active.name}. It stays in the folder for next time.`
    case 'hashing':
    case 'uploading':
      return `Quitting: cancelled uploading ${active.name} and released its reservation. It stays in the folder for next time.`
    case 'finishing':
      return `Quitting after ${active.name} is added to the library, which takes a moment.`
    case 'uploading-subtitles':
      return `Quitting: archiving remaining subtitles for ${active.name} to upload next time.`
  }
}

/** Holds the view state and tells subscribers when it changes. */
export function createViewStore(now: () => number = Date.now) {
  let state = initialState
  const listeners = new Set<() => void>()
  const set = (next: ViewState) => {
    state = next
    for (const l of listeners) l()
  }
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispatch: (event: IngestEvent) => set(reduce(state, event, now())),
    markStopping: () => set({ ...state, stopping: true }),
  }
}

export type ViewStore = ReturnType<typeof createViewStore>

function releaseView(release: ScannedRelease, state: ViewState): ReleaseView {
  const previous = new Map(
    state.releases.flatMap((r) => r.videos).map((v) => [v.path, v]),
  )
  return {
    name: release.name,
    readyAt: release.readyAt,
    videos: release.videos.map((v) => ({
      path: v.path,
      name: v.name,
      retryAt: v.retryAt,
      // A failure message only lives in the event, so carry it over while the retry waits.
      failure:
        v.retryAt === null ? null : (previous.get(v.path)?.failure ?? null),
      done: false,
    })),
  }
}

function updateVideo(
  releases: ReleaseView[],
  path: string,
  patch: Partial<VideoView>,
): ReleaseView[] {
  return releases.map((r) => ({
    ...r,
    videos: r.videos.map((v) => (v.path === path ? { ...v, ...patch } : v)),
  }))
}

function firstLine(text: string): string {
  return text.split('\n')[0]!.trim()
}
