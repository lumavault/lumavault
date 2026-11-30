import { artifactUrl } from '/api.js'
import {
  createEl,
  formatDuration,
  REPLAY_SPEED_OPTIONS,
  statusBadge,
} from '/state.js'

function buildScreenshotCard(label, runId, relPath, altText) {
  const figure = createEl('figure', { className: 'shot-card' })
  figure.append(createEl('figcaption', { text: label }))
  if (relPath) {
    figure.append(
      createEl('img', {
        attrs: {
          src: artifactUrl(runId, relPath),
          alt: altText,
        },
      }),
    )
  } else {
    figure.append(
      createEl('div', {
        className: 'tree-thumb-empty',
        text: 'Not captured',
      }),
    )
  }
  return figure
}

function buildActionReasons(node, selectedCaptureSlug) {
  const reasons = []
  if (selectedCaptureSlug !== null) {
    reasons.push(
      'Open live here is disabled on mid-flow captures because mid-flow captures do not create checkpoints. Switch to Node End to open live here.',
    )
  } else if (
    !node.capabilities.canOpenLive &&
    node.capabilities.openLiveDisabledReason
  ) {
    reasons.push(
      `Open live here disabled: ${node.capabilities.openLiveDisabledReason}.`,
    )
  }
  if (
    !node.capabilities.canReplayFromParent &&
    node.capabilities.replayFromParentDisabledReason
  ) {
    reasons.push(
      `Replay from parent disabled: ${node.capabilities.replayFromParentDisabledReason}.`,
    )
  }
  if (
    !node.capabilities.canShowTrace &&
    node.capabilities.showTraceDisabledReason
  ) {
    reasons.push(
      `Open Trace disabled: ${node.capabilities.showTraceDisabledReason}.`,
    )
  }
  return reasons
}

export function renderNodeDetail(container, state, handlers) {
  const run = state.runPayload
  const node =
    run && state.selectedNodeId ? run.nodes[state.selectedNodeId] : null

  if (!run || !node) {
    container.replaceChildren(
      createEl('div', {
        className: 'empty-state',
        text: 'Select a flow node to inspect screenshots, steps, and replay controls.',
      }),
    )
    return
  }

  const fragment = document.createDocumentFragment()

  const header = createEl('div', { className: 'detail-header' })
  const titleBlock = createEl('div')
  titleBlock.append(
    createEl('h3', {
      className: 'detail-title',
      text: node.title || node.id,
    }),
    createEl('div', {
      className: 'detail-submeta',
      text: `id: ${node.id} | duration: ${formatDuration(node.durationMs)} | checkpoint: ${node.checkpointId ?? 'none'} | parent checkpoint: ${node.effectiveParentCheckpointId ?? 'none'}`,
    }),
  )
  header.append(titleBlock, statusBadge(node.status))
  fragment.append(header)

  const actionBar = createEl('div', { className: 'action-bar' })
  const isBusy = state.pendingAction !== null
  const canJumpHere =
    state.selectedCaptureSlug === null && node.capabilities.canOpenLive

  const jumpBtn = createEl('button', {
    className: 'btn btn-primary',
    text: 'Open live here',
    attrs: { type: 'button', 'data-action': 'open-live' },
  })
  jumpBtn.disabled = isBusy || !canJumpHere
  jumpBtn.addEventListener('click', () => handlers.onOpenLive(node.id))

  const stepBtn = createEl('button', {
    className: 'btn btn-secondary',
    text: 'Replay from parent',
    attrs: { type: 'button', 'data-action': 'replay-parent' },
  })
  stepBtn.disabled = isBusy || !node.capabilities.canReplayFromParent
  stepBtn.addEventListener('click', () => handlers.onReplayFromParent(node.id))

  const manualBtn = createEl('button', {
    className: 'btn btn-secondary',
    text: 'Step manually',
    attrs: { type: 'button', 'data-action': 'step-manual' },
  })
  manualBtn.disabled = isBusy || !node.capabilities.canReplayFromParent
  manualBtn.addEventListener('click', () => handlers.onStepManually(node.id))

  const speedLabel = createEl('label', { className: 'speed-picker' })
  speedLabel.append(createEl('span', { text: 'Speed' }))
  const speedSelect = createEl('select', {
    attrs: {
      'aria-label': 'Replay step speed',
      'data-control': 'replay-speed',
    },
  })
  for (const option of REPLAY_SPEED_OPTIONS) {
    speedSelect.append(
      createEl('option', {
        text: option.label,
        attrs: { value: String(option.value) },
      }),
    )
  }
  speedSelect.value = String(state.replaySlowMoMs)
  speedSelect.disabled = isBusy || !node.capabilities.canReplayFromParent
  speedSelect.addEventListener('change', () => {
    const parsed = Number(speedSelect.value)
    if (Number.isInteger(parsed) && parsed >= 0) {
      handlers.onChangeReplaySpeed(parsed)
    }
  })
  speedLabel.append(speedSelect)

  const traceBtn = createEl('button', {
    className: 'btn btn-secondary',
    text: 'Open Trace',
    attrs: { type: 'button', 'data-action': 'open-trace' },
  })
  traceBtn.disabled = isBusy || !node.capabilities.canShowTrace
  traceBtn.addEventListener('click', () => handlers.onOpenTrace(node.id))

  actionBar.append(jumpBtn, stepBtn, manualBtn, speedLabel, traceBtn)
  fragment.append(actionBar)

  const reasons = buildActionReasons(node, state.selectedCaptureSlug)
  if (reasons.length > 0) {
    const reasonsBox = createEl('div', {
      className: 'action-reasons',
      attrs: { 'data-role': 'action-reasons' },
    })
    for (const reason of reasons) {
      reasonsBox.append(createEl('p', { text: reason }))
    }
    fragment.append(reasonsBox)
  }

  if (node.error) {
    fragment.append(
      createEl('div', {
        className: 'error-box',
        text: node.error,
        attrs: { role: 'alert', 'data-role': 'node-error' },
      }),
    )
  }

  const shotsSection = createEl('div', { className: 'detail-section' })
  shotsSection.append(
    createEl('h3', { text: 'Screenshots & Mid-Flow Captures' }),
  )

  const switcher = createEl('div', {
    className: 'capture-switcher',
    attrs: { 'data-role': 'capture-switcher' },
  })
  const nodeEndBtn = createEl('button', {
    className: `capture-pill${state.selectedCaptureSlug === null ? ' active' : ''}`,
    text: 'Node End',
    attrs: { type: 'button', 'data-capture-slug': '' },
  })
  nodeEndBtn.addEventListener('click', () => handlers.onSelectCapture(null))
  switcher.append(nodeEndBtn)

  for (const capture of node.captures) {
    const capBtn = createEl('button', {
      className: `capture-pill${state.selectedCaptureSlug === capture.slug ? ' active' : ''}`,
      text: capture.label,
      attrs: { type: 'button', 'data-capture-slug': capture.slug },
    })
    capBtn.addEventListener('click', () =>
      handlers.onSelectCapture(capture.slug),
    )
    switcher.append(capBtn)
  }
  shotsSection.append(switcher)

  const activeCapture =
    state.selectedCaptureSlug !== null
      ? (node.captures.find(
          (item) => item.slug === state.selectedCaptureSlug,
        ) ?? null)
      : null

  if (activeCapture) {
    shotsSection.append(
      createEl('div', {
        className: 'detail-submeta',
        text: `Captured URL: ${activeCapture.url} at ${activeCapture.capturedAt}`,
      }),
    )
  }

  const viewportRel = activeCapture
    ? activeCapture.viewportScreenshot
    : node.artifacts.viewportScreenshot
  const fullPageRel = activeCapture
    ? activeCapture.fullPageScreenshot
    : node.artifacts.fullPageScreenshot

  const shotsGrid = createEl('div', {
    className: 'screenshots-grid',
    attrs: { 'data-role': 'screenshots' },
  })
  shotsGrid.append(
    buildScreenshotCard(
      'Viewport',
      run.runId,
      viewportRel,
      `${node.id} viewport screenshot`,
    ),
    buildScreenshotCard(
      'Full Page',
      run.runId,
      fullPageRel,
      `${node.id} full-page screenshot`,
    ),
  )
  shotsSection.append(shotsGrid)
  fragment.append(shotsSection)

  const stepSection = createEl('div', { className: 'detail-section' })
  stepSection.append(createEl('h3', { text: 'Step Log' }))
  if (node.steps.length === 0) {
    stepSection.append(
      createEl('div', {
        className: 'empty-state',
        text: 'No steps defined for this node.',
      }),
    )
  } else {
    const stepList = createEl('ol', {
      className: 'step-list',
      attrs: { 'data-role': 'step-log' },
    })
    node.steps.forEach((step, index) => {
      const li = createEl('li', { className: 'step-item' })
      const row = createEl('div', { className: 'step-row' })
      row.append(
        createEl('span', { text: `${index + 1}. ${step.name}` }),
        createEl('span', {
          text: `${step.status} (${formatDuration(step.durationMs)})`,
        }),
      )
      li.append(row)
      if (step.error) {
        li.append(createEl('div', { className: 'error-box', text: step.error }))
      }
      stepList.append(li)
    })
    stepSection.append(stepList)
  }
  fragment.append(stepSection)

  const a11ySection = createEl('div', {
    className: 'detail-section',
    attrs: { 'data-role': 'a11y-view' },
  })
  a11ySection.append(createEl('h3', { text: 'Accessibility Snapshot' }))
  if (state.a11yLoading) {
    a11ySection.append(
      createEl('div', {
        className: 'empty-state',
        text: 'Loading accessibility snapshot...',
      }),
    )
  } else if (state.a11yError) {
    a11ySection.append(
      createEl('div', { className: 'error-box', text: state.a11yError }),
    )
  } else if (state.a11ySnapshot !== undefined && state.a11ySnapshot !== null) {
    a11ySection.append(
      createEl('pre', {
        className: 'a11y-pre',
        text: JSON.stringify(state.a11ySnapshot, null, 2),
      }),
    )
  } else {
    a11ySection.append(
      createEl('div', {
        className: 'empty-state',
        text: 'No accessibility snapshot recorded for this selection.',
      }),
    )
  }
  fragment.append(a11ySection)

  container.replaceChildren(fragment)
}
