import {
  fetchLatestRun,
  fetchNodeA11y,
  fetchRun,
  fetchRuns,
  nextStepSession,
  openNodeTrace,
  pauseSession,
  playRestSession,
  startJumpSession,
  startStepSession,
  stopSession,
  subscribeSessionEvents,
  takeOverSession,
} from '/api.js'
import { renderNodeDetail } from '/detail-view.js'
import { renderSessionsPanel } from '/sessions-view.js'
import { createEl, createViewerState, formatDuration } from '/state.js'
import { renderFlowTree } from '/tree-view.js'

const state = createViewerState()

const runSelectEl = document.getElementById('run-select')
const runSummaryEl = document.getElementById('run-summary')
const refreshBtnEl = document.getElementById('refresh-btn')
const sseStatusEl = document.getElementById('sse-status')
const bannerEl = document.getElementById('status-banner')
const treeListEl = document.getElementById('flow-tree-list')
const detailContentEl = document.getElementById('node-detail-content')
const sessionsListEl = document.getElementById('sessions-list')

let a11yRequestId = 0

function setBanner(message, isError = false) {
  state.banner = message ? { message, isError } : null
  renderTopBar()
}

function renderTopBar() {
  if (state.runs.length === 0) {
    const opt = createEl('option', {
      text: 'No runs available',
      attrs: { value: '' },
    })
    runSelectEl.replaceChildren(opt)
    runSelectEl.disabled = true
  } else {
    const options = state.runs.map((run) => {
      const label = `${run.runId} (${run.status})${run.isLatest ? ' - latest' : ''}`
      return createEl('option', {
        text: label,
        attrs: { value: run.runId },
      })
    })
    runSelectEl.replaceChildren(...options)
    runSelectEl.disabled = false
    if (state.selectedRunId) {
      runSelectEl.value = state.selectedRunId
    }
  }

  const run = state.runPayload
  if (!run) {
    runSummaryEl.replaceChildren()
  } else {
    const { summary } = run
    runSummaryEl.replaceChildren(
      createEl('span', {
        className: 'badge badge-passed',
        text: `${summary.passed} passed`,
      }),
      createEl('span', {
        className: 'badge badge-failed',
        text: `${summary.failed} failed`,
      }),
      createEl('span', {
        className: 'badge badge-skipped',
        text: `${summary.skipped} skipped`,
      }),
      createEl('span', {
        className: 'badge badge-mode',
        text: formatDuration(summary.durationMs),
      }),
    )
  }

  sseStatusEl.className = `sse-pill sse-${state.sseStatus}`
  sseStatusEl.textContent =
    state.sseStatus === 'connected'
      ? 'Live SSE Connected'
      : state.sseStatus === 'connecting'
        ? 'Connecting...'
        : 'Reconnecting...'

  if (!state.banner) {
    bannerEl.className = 'status-banner hidden'
    bannerEl.textContent = ''
  } else {
    bannerEl.className = `status-banner${state.banner.isError ? ' is-error' : ''}`
    bannerEl.textContent = state.banner.message
  }
}

function renderTree() {
  const prevScrollTop = treeListEl.scrollTop
  renderFlowTree(treeListEl, state, selectNode)
  treeListEl.scrollTop = prevScrollTop
}

function renderDetail() {
  renderNodeDetail(detailContentEl, state, {
    onSelectCapture: selectCapture,
    onOpenLive: handleOpenLive,
    onReplayFromParent: handleReplayFromParent,
    onStepManually: handleStepManually,
    onChangeReplaySpeed: handleChangeReplaySpeed,
    onOpenTrace: handleOpenTrace,
  })
}

function renderSessions() {
  renderSessionsPanel(sessionsListEl, state, {
    onPause: handlePause,
    onNextStep: handleNextStep,
    onPlayRest: handlePlayRest,
    onTakeOver: handleTakeOver,
    onStop: handleStop,
  })
}

function renderPanels() {
  renderTopBar()
  renderTree()
  renderDetail()
  renderSessions()
}

async function loadSelectedA11y() {
  const run = state.runPayload
  const node =
    run && state.selectedNodeId ? run.nodes[state.selectedNodeId] : null
  if (!run || !node) {
    state.a11yLoading = false
    state.a11yError = null
    state.a11ySnapshot = undefined
    return
  }

  const capture =
    state.selectedCaptureSlug !== null
      ? node.captures.find((item) => item.slug === state.selectedCaptureSlug)
      : null
  const hasArtifact = capture
    ? Boolean(capture.a11ySnapshot)
    : Boolean(node.artifacts && node.artifacts.a11ySnapshot)
  if (!hasArtifact) {
    state.a11yLoading = false
    state.a11yError = null
    state.a11ySnapshot = undefined
    return
  }

  const requestId = ++a11yRequestId
  state.a11yLoading = true
  state.a11yError = null
  state.a11ySnapshot = undefined
  renderDetail()

  try {
    const data = await fetchNodeA11y(
      run.runId,
      node.id,
      state.selectedCaptureSlug,
    )
    if (requestId !== a11yRequestId) return
    state.a11ySnapshot = data ? data.snapshot : null
  } catch (err) {
    if (requestId !== a11yRequestId) return
    state.a11yError = err instanceof Error ? err.message : String(err)
  } finally {
    if (requestId === a11yRequestId) {
      state.a11yLoading = false
      renderDetail()
    }
  }
}

function applyRunPayload(payload) {
  state.runPayload = payload
  state.selectedRunId = payload ? payload.runId : null
  state.selectedCaptureSlug = null
  if (payload && state.selectedNodeId && payload.nodes[state.selectedNodeId]) {
    // Keep current node selection across refreshes when it still exists.
  } else {
    state.selectedNodeId =
      payload && payload.nodeOrder.length > 0 ? payload.nodeOrder[0] : null
  }
  renderPanels()
  void loadSelectedA11y()
}

function selectNode(nodeId) {
  state.selectedNodeId = nodeId
  state.selectedCaptureSlug = null
  renderTree()
  renderDetail()
  detailContentEl.scrollTop = 0
  void loadSelectedA11y()
}

function selectCapture(captureSlug) {
  state.selectedCaptureSlug = captureSlug
  renderDetail()
  void loadSelectedA11y()
}

function handleChangeReplaySpeed(slowMoMs) {
  state.replaySlowMoMs = slowMoMs
}

async function runWithActionLock(label, fn) {
  if (state.pendingAction) return
  state.pendingAction = label
  setBanner(label, false)
  renderDetail()
  renderSessions()
  try {
    await fn()
  } catch (err) {
    setBanner(err instanceof Error ? err.message : String(err), true)
  } finally {
    state.pendingAction = null
    renderDetail()
    renderSessions()
  }
}

async function handleOpenLive(nodeId) {
  const run = state.runPayload
  if (!run) return
  await runWithActionLock(`Opening live session for ${nodeId}...`, async () => {
    const res = await startJumpSession({ runId: run.runId, nodeId })
    setBanner(`Live session ${res.session.sessionId} is ready.`, false)
  })
}

async function handleReplayFromParent(nodeId) {
  const run = state.runPayload
  if (!run) return
  await runWithActionLock(`Replaying ${nodeId} from parent...`, async () => {
    const res = await startStepSession({
      runId: run.runId,
      nodeId,
      slowMoMs: state.replaySlowMoMs,
    })
    setBanner(`Step replay ${res.session.sessionId} started.`, false)
  })
}

async function handleStepManually(nodeId) {
  const run = state.runPayload
  if (!run) return
  await runWithActionLock(
    `Opening manual replay for ${nodeId}...`,
    async () => {
      const res = await startStepSession({
        runId: run.runId,
        nodeId,
        slowMoMs: state.replaySlowMoMs,
        manual: true,
      })
      setBanner(
        `Manual replay ${res.session.sessionId} paused before first step.`,
        false,
      )
    },
  )
}

async function handleOpenTrace(nodeId) {
  const run = state.runPayload
  if (!run) return
  await runWithActionLock(
    `Launching Playwright Trace for ${nodeId}...`,
    async () => {
      await openNodeTrace(run.runId, nodeId)
      setBanner(`Launched Playwright Trace viewer for ${nodeId}.`, false)
    },
  )
}

async function handlePause(sessionId) {
  await runWithActionLock(`Pausing ${sessionId}...`, async () => {
    await pauseSession(sessionId)
    setBanner(`Pause requested for session ${sessionId}.`, false)
  })
}

async function handleNextStep(sessionId) {
  await runWithActionLock(`Advancing ${sessionId}...`, async () => {
    await nextStepSession(sessionId)
    setBanner(`Running next step for session ${sessionId}.`, false)
  })
}

async function handlePlayRest(sessionId) {
  await runWithActionLock(`Resuming ${sessionId}...`, async () => {
    await playRestSession(sessionId)
    setBanner(`Resumed automatic replay for session ${sessionId}.`, false)
  })
}

async function handleTakeOver(sessionId) {
  await runWithActionLock(`Taking over ${sessionId}...`, async () => {
    await takeOverSession(sessionId)
    setBanner(`Requested take over for session ${sessionId}.`, false)
  })
}

async function handleStop(sessionId) {
  await runWithActionLock(`Stopping ${sessionId}...`, async () => {
    await stopSession(sessionId)
    setBanner(`Stopped session ${sessionId}.`, false)
  })
}

async function loadInitial(targetRunId = null) {
  try {
    const listData = await fetchRuns()
    state.runs = listData.runs || []
    state.latestRunId = listData.latestRunId || null

    if (targetRunId && state.runs.some((r) => r.runId === targetRunId)) {
      const data = await fetchRun(targetRunId)
      applyRunPayload(data.run)
    } else {
      const latestData = await fetchLatestRun()
      if (Array.isArray(latestData.sessions)) {
        state.sessions = latestData.sessions
      }
      applyRunPayload(latestData.run || null)
    }
  } catch (err) {
    setBanner(err instanceof Error ? err.message : String(err), true)
    renderPanels()
  }
}

runSelectEl.addEventListener('change', async () => {
  const chosen = runSelectEl.value
  if (!chosen) return
  await runWithActionLock(`Loading run ${chosen}...`, async () => {
    const data = await fetchRun(chosen)
    applyRunPayload(data.run)
    setBanner(null)
  })
})

refreshBtnEl.addEventListener('click', () => {
  void loadInitial(state.selectedRunId)
})

subscribeSessionEvents({
  onSessions(sessions) {
    state.sessions = sessions
    renderSessions()
  },
  onStatus(status) {
    state.sseStatus = status
    renderTopBar()
  },
})

void loadInitial()
