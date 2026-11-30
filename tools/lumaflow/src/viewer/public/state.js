export const DEFAULT_REPLAY_SLOW_MO_MS = 500

export const REPLAY_SPEED_OPTIONS = [
  { label: '0ms (Instant)', value: 0 },
  { label: '250ms', value: 250 },
  { label: '500ms', value: 500 },
  { label: '1s', value: 1000 },
  { label: '2s', value: 2000 },
]

export function createViewerState() {
  return {
    runs: [],
    latestRunId: null,
    selectedRunId: null,
    runPayload: null,
    selectedNodeId: null,
    selectedCaptureSlug: null,
    replaySlowMoMs: DEFAULT_REPLAY_SLOW_MO_MS,
    a11yLoading: false,
    a11yError: null,
    a11ySnapshot: undefined,
    sessions: [],
    sseStatus: 'connecting',
    pendingAction: null,
    banner: null,
  }
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    return '0ms'
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`
  }
  return `${(ms / 1000).toFixed(2)}s`
}

export function createEl(tag, options = {}) {
  const el = document.createElement(tag)
  if (options.className) el.className = options.className
  if (options.text !== undefined) el.textContent = options.text
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value !== undefined && value !== null) {
        el.setAttribute(key, String(value))
      }
    }
  }
  return el
}

export function statusBadge(status) {
  return createEl('span', {
    className: `badge badge-${status}`,
    text: status,
  })
}
