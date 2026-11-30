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

    const progress =
      session.mode === 'step'
        ? `Steps: ${session.completedSteps.length} / ${session.totalSteps}${session.currentStep ? ` (current: ${session.currentStep})` : ''}`
        : `Checkpoint: ${session.checkpointId}`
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

    const takeOverBtn = createEl('button', {
      className: 'btn btn-primary',
      text: 'Take over',
      attrs: {
        type: 'button',
        'data-action': 'take-over',
        'data-session-id': session.sessionId,
      },
    })
    takeOverBtn.disabled =
      isBusy || !(session.mode === 'step' && session.status === 'stepping')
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
