async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    ...options,
  })
  const text = await response.text()
  let payload = null
  if (text.length > 0) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = { error: text }
    }
  }
  if (!response.ok) {
    const message =
      payload && typeof payload.error === 'string'
        ? payload.error
        : `Request failed with status ${response.status}`
    throw new Error(message)
  }
  return payload
}

export function artifactUrl(runId, relPath) {
  const encodedPath = relPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `/api/runs/${encodeURIComponent(runId)}/artifacts/${encodedPath}`
}

export function fetchRuns() {
  return requestJson('/api/runs')
}

export function fetchLatestRun() {
  return requestJson('/api/runs/latest')
}

export function fetchRun(runId) {
  return requestJson(`/api/runs/${encodeURIComponent(runId)}`)
}

export function fetchNodeA11y(runId, nodeId, captureSlug) {
  const query =
    captureSlug !== undefined && captureSlug !== null
      ? `?capture=${encodeURIComponent(captureSlug)}`
      : ''
  return requestJson(
    `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/a11y${query}`,
  )
}

export function openNodeTrace(runId, nodeId) {
  return requestJson(
    `/api/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/trace`,
    { method: 'POST', body: '{}' },
  )
}

export function fetchSessions() {
  return requestJson('/api/sessions')
}

export function startJumpSession(body) {
  return requestJson('/api/sessions/jump', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function startStepSession(body) {
  return requestJson('/api/sessions/step', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function pauseSession(sessionId) {
  return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/pause`, {
    method: 'POST',
    body: '{}',
  })
}

export function nextStepSession(sessionId) {
  return requestJson(
    `/api/sessions/${encodeURIComponent(sessionId)}/next-step`,
    { method: 'POST', body: '{}' },
  )
}

export function playRestSession(sessionId) {
  return requestJson(
    `/api/sessions/${encodeURIComponent(sessionId)}/play-rest`,
    { method: 'POST', body: '{}' },
  )
}

export function takeOverSession(sessionId) {
  return requestJson(
    `/api/sessions/${encodeURIComponent(sessionId)}/take-over`,
    { method: 'POST', body: '{}' },
  )
}

export function stopSession(sessionId) {
  return requestJson(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, {
    method: 'POST',
    body: '{}',
  })
}

export function subscribeSessionEvents({ onSessions, onStatus }) {
  const source = new EventSource('/api/events')
  onStatus('connecting')

  source.addEventListener('open', () => {
    onStatus('connected')
  })

  source.addEventListener('sessions', (event) => {
    onStatus('connected')
    try {
      const parsed = JSON.parse(event.data)
      if (Array.isArray(parsed)) {
        onSessions(parsed)
      }
    } catch {
      // Ignore malformed SSE frames.
    }
  })

  source.addEventListener('error', () => {
    onStatus('disconnected')
  })

  return () => {
    source.close()
  }
}
