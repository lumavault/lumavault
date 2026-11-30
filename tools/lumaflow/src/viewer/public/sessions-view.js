import { createEl, statusBadge } from '/state.js'

function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function renderSessionsPanel(container, state, handlers) {
  if (!Array.isArray(state.sessions) || state.sessions.length === 0) {
    container.replaceChildren(
      createEl('div', {
        className: 'empty-state',
        text: 'No active live sessions.',
      }),
    )
    return
  }

  const list = createEl('div', { className: 'session-list' })
  for (const session of state.sessions) {
    const card = createEl('div', {
      className: 'session-card',
      attrs: { 'data-session-id': session.sessionId },
    })

    const head = createEl('div', { className: 'session-card-head' })
    const badges = createEl('div', { className: 'session-actions' })
    badges.append(
      createEl('span', { className: 'badge badge-mode', text: session.mode }),
      statusBadge(session.status),
    )
    head.append(
      createEl('strong', {
        text: session.nodeId || session.checkpointId,
      }),
      badges,
    )
    card.append(head)

    let progress
    if (session.mode === 'step') {
      const counts = `Steps: ${session.completedSteps.length} / ${session.totalSteps}`
      if (session.status === 'paused') {
        progress = session.nextStep
          ? `${counts} (next: ${session.nextStep})`
          : `${counts} (paused)`
      } else if (session.currentStep) {
        const suffix = session.pausePending ? ' - pausing after step' : ''
        progress = `${counts} (current: ${session.currentStep}${suffix})`
      } else {
        progress = counts
      }
    } else {
      progress = `Checkpoint: ${session.checkpointId}`
    }
    card.append(createEl('div', { className: 'session-meta', text: progress }))

    if (isSafeHttpUrl(session.portalUrl)) {
      const link = createEl('a', {
        className: 'session-meta',
        text: session.portalUrl,
        attrs: {
          href: session.portalUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
      })
      card.append(link)
    }

    if (session.error) {
      card.append(
        createEl('div', { className: 'error-box', text: session.error }),
      )
    }

    const actions = createEl('div', { className: 'session-actions' })
    const isBusy = state.pendingAction !== null
    const isStep = session.mode === 'step'
    const isPaused = isStep && session.status === 'paused'
    const isStepping = isStep && session.status === 'stepping'
    const canPause =
      isStepping &&
      !session.pausePending &&
      session.completedSteps.length + 1 < session.totalSteps

    if (isPaused) {
      const nextStepBtn = createEl('button', {
        className: 'btn btn-primary',
        text: 'Next step',
        attrs: {
          type: 'button',
          'data-action': 'next-step',
          'data-session-id': session.sessionId,
        },
      })
      nextStepBtn.disabled = isBusy
      nextStepBtn.addEventListener('click', () =>
        handlers.onNextStep(session.sessionId),
      )
      actions.append(nextStepBtn)
    }

    if (canPause) {
      const pauseBtn = createEl('button', {
        className: 'btn btn-secondary',
        text: 'Pause',
        attrs: {
          type: 'button',
          'data-action': 'pause',
          'data-session-id': session.sessionId,
        },
      })
      pauseBtn.disabled = isBusy
      pauseBtn.addEventListener('click', () =>
        handlers.onPause(session.sessionId),
      )
      actions.append(pauseBtn)
    }

    if (isPaused || (isStepping && session.pausePending)) {
      const playRestBtn = createEl('button', {
        className: 'btn btn-secondary',
        text: 'Play rest',
        attrs: {
          type: 'button',
          'data-action': 'play-rest',
          'data-session-id': session.sessionId,
        },
      })
      playRestBtn.disabled = isBusy
      playRestBtn.addEventListener('click', () =>
        handlers.onPlayRest(session.sessionId),
      )
      actions.append(playRestBtn)
    }

    const takeOverBtn = createEl('button', {
      className: isPaused ? 'btn btn-secondary' : 'btn btn-primary',
      text: 'Take over',
      attrs: {
        type: 'button',
        'data-action': 'take-over',
        'data-session-id': session.sessionId,
      },
    })
    takeOverBtn.disabled = isBusy || !(isStepping || isPaused)
    takeOverBtn.addEventListener('click', () =>
      handlers.onTakeOver(session.sessionId),
    )

    const stopBtn = createEl('button', {
      className: 'btn btn-danger',
      text: 'Stop',
      attrs: {
        type: 'button',
        'data-action': 'stop',
        'data-session-id': session.sessionId,
      },
    })
    stopBtn.disabled = isBusy
    stopBtn.addEventListener('click', () => handlers.onStop(session.sessionId))

    actions.append(takeOverBtn, stopBtn)
    card.append(actions)
    list.append(card)
  }

  container.replaceChildren(list)
}
