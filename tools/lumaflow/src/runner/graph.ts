import { NODE_ID_PATTERN } from './constants'
import type { FlowGraph, FlowNode } from './types'

export function assertNodeId(id: string): void {
  if (!NODE_ID_PATTERN.test(id)) {
    throw new Error(`invalid flow node id: ${id}`)
  }
}

function normalizeFilter(
  filter?: string | readonly string[],
): string[] | undefined {
  if (filter === undefined) return undefined
  const raw = typeof filter === 'string' ? [filter] : [...filter]
  if (raw.length === 0) return undefined
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const trimmed = item.trim()
    if (!trimmed) {
      throw new Error('flow target filter cannot be empty')
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      deduped.push(trimmed)
    }
  }
  return deduped
}

function validateNodes<THandles>(
  flows: readonly FlowNode<THandles>[],
): Map<string, FlowNode<THandles>> {
  const nodesById = new Map<string, FlowNode<THandles>>()

  for (const node of flows) {
    assertNodeId(node.id)
    if (nodesById.has(node.id)) {
      throw new Error(`duplicate flow node id: ${node.id}`)
    }
    for (const step of node.steps) {
      if (typeof step.name !== 'string' || step.name.trim().length === 0) {
        throw new Error(
          `flow node ${node.id} contains a step with an empty name`,
        )
      }
    }
    nodesById.set(node.id, node)
  }

  for (const node of flows) {
    if (node.parent === undefined) continue
    if (node.parent === node.id) {
      throw new Error(`flow node ${node.id} cannot be its own parent`)
    }
    if (!nodesById.has(node.parent)) {
      throw new Error(
        `flow node ${node.id} references unknown parent ${node.parent}`,
      )
    }
  }

  // Walk parent pointers from each node to catch cycles in O(N) without recursion.
  const state = new Map<string, 'visiting' | 'visited'>()
  for (const node of flows) {
    if (state.get(node.id) === 'visited') continue
    const path: string[] = []
    let current: string | undefined = node.id
    while (current !== undefined) {
      const currentState = state.get(current)
      if (currentState === 'visiting') {
        const cycleStart = path.indexOf(current)
        const cycle = [...path.slice(cycleStart), current].join(' -> ')
        throw new Error(`cycle detected in flow tree: ${cycle}`)
      }
      if (currentState === 'visited') {
        break
      }
      state.set(current, 'visiting')
      path.push(current)
      current = nodesById.get(current)?.parent
    }
    for (const visitedId of path) {
      state.set(visitedId, 'visited')
    }
  }

  return nodesById
}

export function buildFlowGraph<THandles = Record<string, unknown>>(
  flows: readonly FlowNode<THandles>[],
  filter?: string | readonly string[],
): FlowGraph<THandles> {
  const allNodesById = validateNodes(flows)
  const targetFilter = normalizeFilter(filter)

  let selectedFlows: FlowNode<THandles>[]
  if (targetFilter) {
    const included = new Set<string>()
    for (const targetId of targetFilter) {
      if (!allNodesById.has(targetId)) {
        throw new Error(`unknown flow target: ${targetId}`)
      }
      let current: string | undefined = targetId
      while (current !== undefined && !included.has(current)) {
        included.add(current)
        current = allNodesById.get(current)?.parent
      }
    }
    selectedFlows = flows.filter((node) => included.has(node.id))
  } else {
    selectedFlows = [...flows]
  }

  const nodesById = new Map<string, FlowNode<THandles>>()
  const childrenById = new Map<string | null, FlowNode<THandles>[]>()
  for (const node of selectedFlows) {
    nodesById.set(node.id, node)
    const parentKey = node.parent ?? null
    const siblings = childrenById.get(parentKey)
    if (siblings) {
      siblings.push(node)
    } else {
      childrenById.set(parentKey, [node])
    }
  }

  const roots = childrenById.get(null) ?? []

  // Build deterministic tree order by depth-first preorder traversal from roots.
  const nodeOrder: string[] = []
  const stack: FlowNode<THandles>[] = [...roots].reverse()
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current) continue
    nodeOrder.push(current.id)
    const children = childrenById.get(current.id)
    if (children) {
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i]
        if (child) stack.push(child)
      }
    }
  }

  const getDescendants = (nodeId: string): string[] => {
    const descendants: string[] = []
    const queue: FlowNode<THandles>[] = [...(childrenById.get(nodeId) ?? [])]
    while (queue.length > 0) {
      const current = queue.shift()
      if (!current) continue
      descendants.push(current.id)
      const children = childrenById.get(current.id)
      if (children) {
        queue.push(...children)
      }
    }
    return descendants
  }

  return {
    nodesById,
    childrenById,
    roots,
    nodeOrder,
    ...(targetFilter ? { targetFilter } : {}),
    getDescendants,
  }
}
