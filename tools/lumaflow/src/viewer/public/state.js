export function createViewerState() {
  return {
    runs: [],
    latestRunId: null,
    selectedRunId: null,
    runPayload: null,
    selectedNodeId: null,
    selectedCaptureSlug: null,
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
