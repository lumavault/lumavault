import { artifactUrl } from '/api.js'
import { createEl, formatDuration, statusBadge } from '/state.js'

function pickThumbnailPath(node) {
  if (node.artifacts && node.artifacts.viewportScreenshot) {
    return node.artifacts.viewportScreenshot
  }
  if (Array.isArray(node.captures) && node.captures.length > 0) {
    const lastCapture = node.captures[node.captures.length - 1]
    if (lastCapture && lastCapture.viewportScreenshot) {
      return lastCapture.viewportScreenshot
    }
  }
  return null
}

export function renderFlowTree(container, state, onSelectNode) {
  const run = state.runPayload
  if (!run) {
    const empty = createEl('div', {
      className: 'empty-state',
      text: 'No flow runs recorded yet. Execute a flow run to view contact sheets.',
    })
    container.replaceChildren(empty)
    return
  }

  if (run.nodeOrder.length === 0) {
    const empty = createEl('div', {
      className: 'empty-state',
      text: `Run ${run.runId} contains 0 flow nodes.`,
    })
    container.replaceChildren(empty)
    return
  }

  const list = createEl('div', { className: 'tree-list' })
  for (const nodeId of run.nodeOrder) {
    const node = run.nodes[nodeId]
    if (!node) continue

    const isSelected = state.selectedNodeId === node.id
    const card = createEl('button', {
      className: `tree-card${isSelected ? ' selected' : ''}`,
      attrs: {
        type: 'button',
        'data-node-id': node.id,
        'aria-current': isSelected ? 'true' : 'false',
      },
    })
    card.style.marginLeft = `${Math.min(node.depth, 6) * 14}px`
    card.style.width = `calc(100% - ${Math.min(node.depth, 6) * 14}px)`

    const top = createEl('div', { className: 'tree-card-top' })
    const titleWrap = createEl('div')
    titleWrap.append(
      createEl('div', {
        className: 'tree-card-title',
        text: node.title || node.id,
      }),
    )
    if (node.title && node.title !== node.id) {
      titleWrap.append(
        createEl('div', {
          className: 'detail-submeta',
          text: node.id,
        }),
      )
    }
    top.append(titleWrap, statusBadge(node.status))

    const meta = createEl('div', { className: 'tree-card-meta' })
    meta.append(
      createEl('span', { text: formatDuration(node.durationMs) }),
      createEl('span', {
        text: `${node.steps.length} step${node.steps.length === 1 ? '' : 's'}`,
      }),
    )
    if (node.captures.length > 0) {
      meta.append(
        createEl('span', {
          text: `${node.captures.length} capture${node.captures.length === 1 ? '' : 's'}`,
        }),
      )
    }
    if (node.parentId) {
      meta.append(createEl('span', { text: `parent: ${node.parentId}` }))
    }

    card.append(top, meta)

    const thumbRel = pickThumbnailPath(node)
    if (thumbRel) {
      const img = createEl('img', {
        className: 'tree-thumb',
        attrs: {
          src: artifactUrl(run.runId, thumbRel),
          alt: `${node.id} thumbnail`,
          loading: 'lazy',
        },
      })
      card.append(img)
    } else {
      card.append(
        createEl('div', {
          className: 'tree-thumb-empty',
          text: 'No screenshot captured',
        }),
      )
    }

    card.addEventListener('click', () => onSelectNode(node.id))
    list.append(card)
  }

  container.replaceChildren(list)
}
